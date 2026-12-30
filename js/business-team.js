// js/business-team.js
// Team, Locations, Email Invites & Audit Log modal for Valuon Business Dashboard.

import { attachModalA11y } from './modal-a11y.js?v=202612301525';
import { attachHoldToConfirm } from './ui-effects.js?v=202612301525';
import { normalizePhone, splitPhone, getDefaultPhoneCountry, populateDialCodeSelect, wirePhoneInputPair } from './phone-utils.js?v=202612301525';
import { populateTimezoneSelect } from './timezone-utils.js?v=202612301525';

export function createPanel({
    panelState,
    syncBodyModalLock,
    client,
    bizLang,
    refreshBusinessContext,
}) {
    const modal = document.getElementById('shop-team-modal');
    const closeBtn = document.getElementById('close-shop-team-modal');
    const backdrop = modal?.querySelector('.modal-backdrop');
    const tabsWrap = document.getElementById('team-modal-tabs');
    const tabIndicator = document.getElementById('team-tab-indicator');
    const tabBtns = modal ? Array.from(modal.querySelectorAll('[data-team-tab]')) : [];
    const panels = {
        staff: document.getElementById('team-tab-staff'),
        locations: document.getElementById('team-tab-locations'),
        audit: document.getElementById('team-tab-audit'),
    };

    const inviteModal = document.getElementById('team-invite-modal');
    const closeInviteModalBtn = document.getElementById('close-team-invite-modal');
    const cancelInviteBtn = document.getElementById('cancel-team-invite-btn');
    const inviteCollapse = document.getElementById('team-invite-collapse');
    const toggleInviteBtn = document.getElementById('team-toggle-invite-btn');
    const toggleInviteLabel = document.getElementById('team-toggle-invite-label');
    const membersCountEl = document.getElementById('team-members-count');
    const invitesCountEl = document.getElementById('team-invites-count');
    const staffSubtabsWrap = document.getElementById('team-staff-subtabs');
    const staffSubtabBtns = modal ? Array.from(modal.querySelectorAll('[data-staff-subtab]')) : [];
    const staffActiveCountEl = document.getElementById('team-staff-active-count');
    const staffPendingCountEl = document.getElementById('team-staff-pending-count');
    let activeStaffSubtab = 'active';
    const inviteForm = document.getElementById('team-invite-form');
    const inviteEmailInput = document.getElementById('team-invite-email');
    const inviteEmailPasteBtn = document.getElementById('team-invite-email-paste');
    const inviteNameInput = document.getElementById('team-invite-name');
    const inviteRoleGroup = document.getElementById('team-invite-role-group');
    const inviteRoleRadios = inviteRoleGroup ? Array.from(inviteRoleGroup.querySelectorAll('input[name="team-invite-role"]')) : [];
    const inviteAllLocsCollapse = document.getElementById('team-invite-all-locs-collapse');
    const inviteAllLocsWrap = document.getElementById('team-invite-all-locs-wrap');
    const inviteAllLocsCb = document.getElementById('team-invite-all-locs');
    const inviteLocsCollapse = document.getElementById('team-invite-locs-collapse');
    const inviteLocsList = document.getElementById('team-invite-locs-list');
    const inviteSubmitBtn = document.getElementById('team-invite-submit-btn');
    const inviteSubmitLabel = document.getElementById('team-invite-submit-label');
    const inviteLinkBox = document.getElementById('team-invite-link-box');
    const inviteLinkInput = document.getElementById('team-invite-link-input');
    const inviteLinkCopyBtn = document.getElementById('team-invite-link-copy-btn');

    const memberModal = document.getElementById('team-member-modal');
    const memberModalTitle = document.getElementById('team-member-modal-title');
    const memberModalSubtitle = document.getElementById('team-member-modal-subtitle');
    const closeMemberModalBtn = document.getElementById('close-team-member-modal');
    const cancelMemberBtn = document.getElementById('cancel-team-member-btn');
    const memberForm = document.getElementById('team-member-form');
    const memberEditIdInput = document.getElementById('team-member-edit-id');
    const memberEditNameInput = document.getElementById('team-member-edit-name');
    const memberRoleWrap = document.getElementById('team-member-role-wrap');
    const memberRoleRadios = Array.from(document.querySelectorAll('input[name="team-member-edit-role"]'));
    const memberStatusRadios = Array.from(document.querySelectorAll('input[name="team-member-edit-status"]'));
    const memberAllLocsCollapse = document.getElementById('team-member-all-locs-collapse');
    const memberAllLocsWrap = document.getElementById('team-member-all-locs-wrap');
    const memberEditAllLocsCb = document.getElementById('team-member-edit-all-locs');
    const memberLocsCollapse = document.getElementById('team-member-locs-collapse');
    const memberEditLocsBox = document.getElementById('team-member-edit-locs');
    const memberArchivedLocsWrap = document.getElementById('team-member-archived-locs-wrap');
    const memberArchivedLocsLabel = document.getElementById('team-member-archived-locs-label');
    const memberEditArchivedLocsBox = document.getElementById('team-member-edit-archived-locs');
    const memberSaveBtn = document.getElementById('save-team-member-btn');

    const invitesListEl = document.getElementById('team-invites-list');
    const membersListEl = document.getElementById('team-members-list');

    const locModal = document.getElementById('team-location-modal');
    const locModalTitle = document.getElementById('team-loc-modal-title');
    const locModalIcon = document.getElementById('team-loc-modal-icon');
    const closeLocModalBtn = document.getElementById('close-team-loc-modal');
    const locCollapse = document.getElementById('team-loc-collapse');
    const toggleLocBtn = document.getElementById('team-toggle-loc-btn');
    const toggleLocLabel = document.getElementById('team-toggle-loc-label');
    const locationsCountEl = document.getElementById('team-locations-count');
    const locForm = document.getElementById('team-location-form');
    const locIdInput = document.getElementById('team-loc-id');
    const locNameInput = document.getElementById('team-loc-name');
    const locAddrInput = document.getElementById('team-loc-address');
    const locPhoneCountry = document.getElementById('team-loc-phone-country');
    const locPhoneInput = document.getElementById('team-loc-phone');
    const locPhoneClearBtn = document.getElementById('clear-team-loc-phone');
    const locEmailInput = document.getElementById('team-loc-email');
    const locEmailClearBtn = document.getElementById('clear-team-loc-email');
    const locPrefixInput = document.getElementById('team-loc-prefix');
    const locSubmitBtn = document.getElementById('team-loc-submit-btn');
    const locSubmitLabel = document.getElementById('team-loc-submit-label');
    const locCancelEditBtn = document.getElementById('team-loc-cancel-edit-btn');
    const locOrphanAlert = document.getElementById('team-loc-orphan-alert');
    const locationsListEl = document.getElementById('team-locations-list');

    const cashierActivityListEl = document.getElementById('team-cashier-activity-list');
    const auditListEl = document.getElementById('team-audit-list');
    const auditSubtabsWrap = document.getElementById('team-audit-subtabs');
    const auditSubtabBtns = modal ? Array.from(modal.querySelectorAll('[data-audit-subtab]')) : [];
    let activeAuditSubtab = 'cashier';

    function positionSubtabThumb(wrap) {
        if (!wrap || wrap.classList.contains('is-hidden')) return;
        const thumb = wrap.querySelector('.team-subtab-thumb');
        const activeBtn = wrap.querySelector('.team-audit-subtab.is-active');
        if (!thumb || !activeBtn) return;
        requestAnimationFrame(() => {
            const w = activeBtn.offsetWidth;
            if (!w) return;
            thumb.style.width = `${w}px`;
            thumb.style.transform = `translate3d(${activeBtn.offsetLeft - 3}px, 0, 0)`;
            thumb.classList.add('is-ready');
        });
    }

    function setAuditSubtab(subtab, { instant = false } = {}) {
        const next = subtab === 'admin' ? 'admin' : 'cashier';
        const prev = activeAuditSubtab;
        const dirClass = !instant && prev !== next ? (next === 'admin' ? 'is-dir-right' : 'is-dir-left') : '';
        activeAuditSubtab = next;
        auditSubtabBtns.forEach((btn) => {
            const on = btn.dataset.auditSubtab === activeAuditSubtab;
            btn.classList.toggle('is-active', on);
            btn.setAttribute('aria-selected', String(on));
        });
        const showCashier = activeAuditSubtab === 'cashier';
        cashierActivityListEl?.classList.toggle('is-hidden', !showCashier);
        auditListEl?.classList.toggle('is-hidden', showCashier);
        positionSubtabThumb(auditSubtabsWrap);
        const shownEl = showCashier ? cashierActivityListEl : auditListEl;
        if (dirClass && shownEl) {
            shownEl.classList.remove('is-dir-left', 'is-dir-right');
            void shownEl.offsetWidth;
            shownEl.classList.add(dirClass);
            shownEl.addEventListener('animationend', () => {
                shownEl.classList.remove('is-dir-left', 'is-dir-right');
            }, { once: true });
        }
    }

    auditSubtabBtns.forEach((btn) => {
        btn.addEventListener('click', () => setAuditSubtab(btn.dataset.auditSubtab));
    });

    function wireLocalClearBtn(inputEl, btnEl) {
        if (!inputEl || !btnEl) return { sync: () => {} };
        const sync = () => {
            btnEl.classList.toggle('is-hidden', !String(inputEl.value || '').trim());
        };
        inputEl.addEventListener('input', sync);
        btnEl.addEventListener('click', () => {
            inputEl.value = '';
            inputEl.dispatchEvent(new Event('input', { bubbles: true }));
            inputEl.focus({ preventScroll: true });
            sync();
        });
        sync();
        return { sync };
    }

    const locPhoneClear = wireLocalClearBtn(locPhoneInput, locPhoneClearBtn);
    const locEmailClear = wireLocalClearBtn(locEmailInput, locEmailClearBtn);

    let locPhonePair = null;
    if (locPhoneCountry && locPhoneInput) {
        populateDialCodeSelect(locPhoneCountry, bizLang(), getDefaultPhoneCountry(null, bizLang()));
        locPhonePair = wirePhoneInputPair(locPhoneCountry, locPhoneInput);
    }

    let state = {
        role: 'owner',
        locations: [],
        members: [],
        invites: [],
        audit_log: [],
    };
    let activeTab = 'staff';
    let editingMemberId = null;
    let needsContextRefresh = false;
    let initialCollapseSynced = false;

    function setInviteFormOpen(open) {
        if (inviteModal) {
            if (open) {
                modal?.querySelector('.modal-content')?.classList.add('is-stacked-behind');
                if (modal) modal.inert = true;
                inviteModal.classList.remove('closing', 'is-hidden');
                inviteModal.setAttribute('aria-hidden', 'false');
            } else if (!inviteModal.classList.contains('is-hidden')) {
                inviteModal.classList.add('closing');
                modal?.querySelector('.modal-content')?.classList.remove('is-stacked-behind');
                if (modal) modal.inert = false;
                setTimeout(() => {
                    inviteModal.classList.add('is-hidden');
                    inviteModal.classList.remove('closing');
                    inviteModal.setAttribute('aria-hidden', 'true');
                }, 200);
            }
        } else if (inviteCollapse) {
            inviteCollapse.classList.toggle('is-collapsed', !open);
            inviteCollapse.inert = !open;
        }
        toggleInviteBtn?.classList.toggle('is-active', Boolean(open));
        toggleInviteBtn?.setAttribute('aria-expanded', open ? 'true' : 'false');
        if (toggleInviteLabel) toggleInviteLabel.textContent = tr('Пригласить', 'Invite');
    }

    function setLocFormOpen(open, { isEdit = false } = {}) {
        if (locModal) {
            if (open) {
                if (locModalTitle) {
                    locModalTitle.textContent = isEdit
                        ? tr('Редактировать точку', 'Edit Location')
                        : tr('Новая точка', 'New Location');
                }
                if (locModalIcon) {
                    locModalIcon.innerHTML = isEdit
                        ? '<i class="fa-solid fa-pen"></i>'
                        : '<i class="fa-solid fa-location-dot"></i>';
                }
                modal?.querySelector('.modal-content')?.classList.add('is-stacked-behind');
                if (modal) modal.inert = true;
                locModal.classList.remove('closing', 'is-hidden');
                locModal.setAttribute('aria-hidden', 'false');
            } else if (!locModal.classList.contains('is-hidden')) {
                locModal.classList.add('closing');
                modal?.querySelector('.modal-content')?.classList.remove('is-stacked-behind');
                if (modal) modal.inert = false;
                setTimeout(() => {
                    locModal.classList.add('is-hidden');
                    locModal.classList.remove('closing');
                    locModal.setAttribute('aria-hidden', 'true');
                }, 200);
            }
        } else if (locCollapse) {
            locCollapse.classList.toggle('is-collapsed', !open);
            locCollapse.inert = !open;
        }
        toggleLocBtn?.classList.toggle('is-active', Boolean(open));
        toggleLocBtn?.setAttribute('aria-expanded', open ? 'true' : 'false');
        if (toggleLocLabel) {
            toggleLocLabel.textContent = (typeof window.t === 'function' && window.t('team_add_loc_short') !== 'team_add_loc_short')
                ? window.t('team_add_loc_short')
                : tr('Добавить', 'Add');
        }
    }

    const isRu = () => bizLang() === 'ru';
    const tr = (ru, en) => (isRu() ? ru : en);

    const escapeHtml = (v) => String(v ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');

    const roleLabel = (role) => {
        if (role === 'owner') return tr('Владелец', 'Owner');
        if (role === 'manager') return tr('Менеджер', 'Manager');
        return tr('Кассир', 'Cashier');
    };

    const statusLabel = (status) => {
        if (status === 'active') return tr('Активен', 'Active');
        if (status === 'suspended') return tr('На паузе', 'Paused');
        return tr('Отозван', 'Revoked');
    };

    const buildInviteUrl = (email) => {
        const qs = new URLSearchParams({
            email: String(email || '').trim().toLowerCase(),
            redirect: '/business.html',
        });
        return `${window.location.origin}/register.html?${qs.toString()}`;
    };

    const formatDateTime = (iso) => {
        if (!iso) return '';
        try {
            return new Date(iso).toLocaleString(isRu() ? 'ru-RU' : 'en-GB', {
                day: '2-digit',
                month: 'short',
                year: 'numeric',
                hour: '2-digit',
                minute: '2-digit',
                second: '2-digit',
            });
        } catch (_) {
            return String(iso).slice(0, 19);
        }
    };

    function focusFieldQuietly(el) {
        if (!el) return;
        el.classList.remove('is-field-error');
        void el.offsetWidth;
        el.classList.add('is-field-error');
        setTimeout(() => el.classList.remove('is-field-error'), 1600);
        try {
            el.focus({ preventScroll: true });
        } catch (_) { /* ignore */ }
        try {
            el.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
        } catch (_) { /* ignore */ }
    }

    const translateRpcError = (err) => {
        const msg = String(err?.message || err || '');
        if (msg.includes('INVALID_TIMEZONE')) return tr('Некорректный часовой пояс (напр. Europe/London)', 'Invalid time zone (e.g. Europe/London)');
        if (msg.includes('INVALID_CONTACT_EMAIL') || msg.includes('INVALID_EMAIL')) return tr('Введите корректный email', 'Enter a valid email address');
        if (msg.includes('INVALID_CONTACT_PHONE')) return tr('Введите корректный номер телефона', 'Enter a valid phone number');
        if (msg.includes('INVALID_PATCH_FIELD') || msg.includes('INVALID_PATCH_TYPE')) return tr('Некорректные данные формы', 'Invalid form data');
        if (msg.includes('INVALID_DISPLAY_NAME')) return tr('Укажите имя сотрудника', 'Enter employee display name');
        if (msg.includes('INVALID_LOCATIONS') || msg.includes('AT_LEAST_ONE_LOCATION_REQUIRED')) {
            return tr('Выберите хотя бы одну активную точку', 'Select at least one active location');
        }
        if (msg.includes('STAFF_LIMIT_REACHED') || msg.includes('MAX_MEMBERS_REACHED')) {
            return tr('Достигнут лимит активных сотрудников (25)', 'Your shop has reached the limit of 25 active team members');
        }
        if (msg.includes('OWNER_ONLY_RESTORE')) {
            return tr('Восстановить доступ сотрудника может только владелец магазина', "Only the shop owner can restore this employee's access");
        }
        if (msg.includes('LOCATION_LIMIT_REACHED')) return tr('Достигнут лимит активных точек (10)', 'Active locations limit reached (10)');
        if (msg.includes('PREFIX_LOCKED_AFTER_RECEIPTS')) return tr('Префикс нельзя изменить после выдачи чеков с этим префиксом', 'Prefix cannot be changed after receipts have been issued with it');
        if (msg.includes('PREFIX_BELONGS_TO_ARCHIVED_LOCATION')) return tr('Этот префикс принадлежит архивной точке. Восстановите её или выберите другой префикс.', 'This prefix belongs to an archived location. Restore it or choose another prefix.');
        if (msg.includes('REGISTER_INFO_UNAVAILABLE')) return tr('Не удалось загрузить актуальные данные о кассах. Попробуйте ещё раз.', 'Couldn\'t load the latest register information. Please try again.');
        if (msg.includes('INVALID_LOCATION_ADDRESS')) return tr('Укажите адрес точки', 'Enter location address');
        if (msg.includes('idx_shop_locations_unique_prefix') || msg.includes('23505')) {
            return tr('Этот префикс чеков уже используется другой точкой (в т.ч. в архиве)', 'This receipt prefix is already used by another location (including archived)');
        }
        if (msg.includes('INVALID_PREFIX') || msg.includes('INVALID_RECEIPT_PREFIX')) return tr('Префикс: 2–6 латинских букв/цифр (напр. MAN)', 'Prefix must be 2–6 letters/digits (e.g. MAN)');
        if (msg.includes('CANNOT_ARCHIVE_LAST_LOCATION')) return tr('Нельзя архивировать последнюю активную точку', 'Cannot archive the last active location');
        if (msg.includes('FORBIDDEN_CROSS_LOCATION_MEMBER')) return tr('Этот кассир работает и в других точках — управлять им может только владелец', 'This cashier works in other locations — only the owner can modify them');
        if (msg.includes('FORBIDDEN_CROSS_LOCATION_INVITE')) return tr('Нет прав на отзыв этого приглашения', 'Not allowed to revoke this invite');
        if (msg.includes('FORBIDDEN')) return tr('Недостаточно прав для этого действия', 'You do not have permission for this action');
        return tr('Не удалось выполнить операцию', 'Operation failed');
    };

    function updateTabIndicator(instant = false) {
        if (!tabsWrap || !tabIndicator) return;
        const activeBtn = tabBtns.find((b) => b.dataset.teamTab === activeTab && !b.classList.contains('is-hidden'));
        if (!activeBtn) {
            tabIndicator.style.opacity = '0';
            return;
        }
        const width = activeBtn.offsetWidth;
        if (!width) return;
        if (instant) tabIndicator.style.transition = 'none';
        tabIndicator.style.width = `${width}px`;
        tabIndicator.style.transform = `translate3d(${activeBtn.offsetLeft - 4}px, 0, 0)`;
        tabIndicator.style.opacity = '1';
        if (instant) {
            void tabIndicator.offsetWidth;
            tabIndicator.style.transition = '';
        }
    }

    const TAB_ORDER = { staff: 0, locations: 1, audit: 2 };

    function setTab(nextTab, { instant = false } = {}) {
        if (state.role !== 'owner' && nextTab !== 'staff') nextTab = 'staff';
        if (!instant && nextTab === activeTab) return;
        const prevTab = activeTab;
        const dirClass = !instant && prevTab !== nextTab
            ? ((TAB_ORDER[nextTab] ?? 0) < (TAB_ORDER[prevTab] ?? 0) ? 'is-dir-left' : 'is-dir-right')
            : '';
        activeTab = nextTab;
        const visibleCount = state.role === 'owner' ? 3 : 1;
        if (tabsWrap) {
            tabsWrap.style.gridTemplateColumns = `repeat(${visibleCount}, minmax(0, 1fr))`;
            tabsWrap.classList.toggle('is-hidden', visibleCount <= 1);
        }
        tabBtns.forEach((btn) => {
            const tab = btn.dataset.teamTab;
            const visible = state.role === 'owner' || tab === 'staff';
            btn.classList.toggle('is-hidden', !visible);
            const active = tab === activeTab;
            btn.classList.toggle('active', active);
            btn.setAttribute('aria-selected', String(active));
        });
        Object.entries(panels).forEach(([key, el]) => {
            if (!el) return;
            const isCurrent = key === activeTab;
            el.classList.remove('is-dir-left', 'is-dir-right');
            el.classList.toggle('is-hidden', !isCurrent);
            el.classList.toggle('is-active', isCurrent);
            if (isCurrent && dirClass) {
                void el.offsetWidth;
                el.classList.add(dirClass);
            }
        });
        requestAnimationFrame(() => {
            updateTabIndicator(instant);
            if (activeTab === 'staff') positionSubtabThumb(staffSubtabsWrap);
            if (activeTab === 'locations') positionSubtabThumb(locSubtabsWrap);
            if (activeTab === 'audit') positionSubtabThumb(auditSubtabsWrap);
        });
    }

    function setStaffSubtab(subtab, { instant = false } = {}) {
        const next = subtab === 'pending' ? 'pending' : 'active';
        const prev = activeStaffSubtab;
        const dirClass = !instant && prev !== next ? (next === 'pending' ? 'is-dir-right' : 'is-dir-left') : '';
        activeStaffSubtab = next;
        staffSubtabBtns.forEach((btn) => {
            const on = btn.dataset.staffSubtab === activeStaffSubtab;
            btn.classList.toggle('is-active', on);
            btn.setAttribute('aria-selected', String(on));
        });
        positionSubtabThumb(staffSubtabsWrap);
        const showMembers = activeStaffSubtab === 'active';
        membersListEl?.classList.toggle('is-hidden', !showMembers);
        invitesListEl?.classList.toggle('is-hidden', showMembers);
        const shownEl = showMembers ? membersListEl : invitesListEl;
        if (dirClass && shownEl) {
            shownEl.classList.remove('is-dir-left', 'is-dir-right');
            void shownEl.offsetWidth;
            shownEl.classList.add(dirClass);
            shownEl.addEventListener('animationend', () => {
                shownEl.classList.remove('is-dir-left', 'is-dir-right');
            }, { once: true });
        }
    }

    staffSubtabBtns.forEach((btn) => {
        btn.addEventListener('click', () => setStaffSubtab(btn.dataset.staffSubtab));
    });

    function activeLocations() {
        return (state.locations || []).filter((l) => !l.archived_at);
    }

    function locationNameById(id) {
        const found = (state.locations || []).find((l) => String(l.id) === String(id));
        return found ? found.name : '—';
    }

    function getSelectedInviteRole() {
        const checked = inviteRoleRadios.find((r) => r.checked);
        return checked?.value === 'manager' ? 'manager' : 'cashier';
    }

    function setSelectedInviteRole(role) {
        const target = role === 'manager' ? 'manager' : 'cashier';
        inviteRoleRadios.forEach((r) => {
            r.checked = r.value === target;
        });
    }

    function renderLocationChecklistRows(locs, checkedSet, { archivedNote = '' } = {}) {
        return locs.map((loc, idx) => {
            const isChecked = checkedSet === null
                ? (locs.length === 1 || idx === 0)
                : checkedSet.has(String(loc.id));
            const prefixHtml = loc.receipt_prefix
                ? `<span class="team-loc-row-prefix">${escapeHtml(loc.receipt_prefix)}</span>`
                : '';
            const subHtml = archivedNote
                ? `<span class="team-loc-row-sub">${escapeHtml(archivedNote)}</span>`
                : '';
            return `<label class="team-loc-row${archivedNote ? ' is-archived' : ''}">
                <input type="checkbox" value="${escapeHtml(loc.id)}" ${isChecked ? 'checked' : ''}>
                <span class="team-loc-row-main">
                    <span class="team-loc-row-title">
                        <span class="team-loc-row-name">${escapeHtml(loc.name)}</span>
                        ${prefixHtml}
                    </span>
                    ${subHtml}
                </span>
                <span class="team-custom-check" aria-hidden="true"></span>
            </label>`;
        }).join('');
    }

    function syncInviteSubmitState() {
        if (!inviteSubmitBtn) return;
        const email = String(inviteEmailInput?.value || '').trim().toLowerCase();
        const emailOk = Boolean(email && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email));
        const nameOk = Boolean(String(inviteNameInput?.value || '').trim());
        const isOwner = state.role === 'owner';
        const role = isOwner ? getSelectedInviteRole() : 'cashier';
        const allLocs = Boolean(isOwner && role === 'manager' && inviteAllLocsCb?.checked);
        const locCount = inviteLocsList?.querySelectorAll('input[type="checkbox"]:checked').length || 0;
        const locOk = allLocs || locCount > 0;
        inviteSubmitBtn.disabled = !(emailOk && nameOk && locOk);
    }

    function syncInviteFormControls() {
        if (!inviteAllLocsWrap || !inviteLocsList) return;
        const isOwner = state.role === 'owner';
        const mgrOpt = inviteRoleGroup?.querySelector('[data-role-opt="manager"]');
        if (mgrOpt) {
            mgrOpt.classList.toggle('is-hidden', !isOwner);
            mgrOpt.hidden = !isOwner;
        }
        inviteRoleRadios.forEach((r) => {
            if (r.value === 'manager') r.disabled = !isOwner;
        });
        if (!isOwner && getSelectedInviteRole() === 'manager') {
            setSelectedInviteRole('cashier');
        }
        const selectedRole = getSelectedInviteRole();
        const canAllLocs = isOwner && selectedRole === 'manager';
        if (inviteAllLocsCollapse) {
            inviteAllLocsCollapse.classList.toggle('is-collapsed', !canAllLocs);
            inviteAllLocsCollapse.inert = !canAllLocs;
        }
        if (!canAllLocs && inviteAllLocsCb) inviteAllLocsCb.checked = false;

        const locs = activeLocations();
        const checkedAll = Boolean(canAllLocs && inviteAllLocsCb?.checked);
        if (inviteLocsCollapse) {
            inviteLocsCollapse.classList.toggle('is-collapsed', checkedAll);
            inviteLocsCollapse.inert = checkedAll;
        }

        const prevChecked = new Set(
            Array.from(inviteLocsList.querySelectorAll('input[type="checkbox"]:checked')).map((el) => el.value)
        );
        inviteLocsList.innerHTML = renderLocationChecklistRows(locs, prevChecked.size > 0 ? prevChecked : null);
        syncInviteSubmitState();
    }

    function renderInvites() {
        if (!invitesListEl) return;
        const invites = state.invites || [];
        if (invitesCountEl) invitesCountEl.textContent = invites.length > 0 ? `: ${invites.length}` : '';
        if (staffPendingCountEl) staffPendingCountEl.textContent = `(${invites.length})`;
        positionSubtabThumb(staffSubtabsWrap);
        if (invites.length === 0) {
            invitesListEl.innerHTML = `<div class="team-empty-note">${escapeHtml(tr('Нет активных приглашений', 'No pending invitations'))}</div>`;
            return;
        }
        invitesListEl.innerHTML = invites.map((inv) => {
            const locText = inv.all_locations
                ? tr('Все точки', 'All locations')
                : (Array.isArray(inv.location_ids) && inv.location_ids.length
                    ? inv.location_ids.map(locationNameById).join(', ')
                    : '—');
            return `<div class="team-row-card" data-invite-id="${escapeHtml(inv.id)}">
                <div class="team-row-main">
                    <div class="team-row-title-line">
                        <strong>${escapeHtml(inv.display_name || inv.email)}</strong>
                        <span class="team-pill is-role">${escapeHtml(roleLabel(inv.role))}</span>
                        <span class="team-pill is-pending">${escapeHtml(tr('Ожидает', 'Pending'))}</span>
                    </div>
                    <div class="team-row-meta">
                        <span><i class="fa-regular fa-envelope"></i> ${escapeHtml(inv.email)}</span>
                        <span><i class="fa-solid fa-location-dot"></i> ${escapeHtml(locText)}</span>
                        <span><i class="fa-regular fa-clock"></i> ${escapeHtml(tr('до', 'until'))} ${escapeHtml(formatDateTime(inv.expires_at))}</span>
                    </div>
                </div>
                <div class="team-row-actions">
                    <button type="button" class="btn btn-outline btn-sm team-copy-invite-btn" data-email="${escapeHtml(inv.email)}">
                        <i class="fa-regular fa-copy"></i> ${escapeHtml(tr('Ссылка', 'Copy link'))}
                    </button>
                    <button type="button" class="btn btn-outline btn-sm is-danger team-revoke-invite-btn" data-id="${escapeHtml(inv.id)}">
                        ${escapeHtml(tr('Отозвать', 'Revoke'))}
                    </button>
                </div>
            </div>`;
        }).join('');

        invitesListEl.querySelectorAll('.team-copy-invite-btn').forEach((btn) => {
            btn.addEventListener('click', async () => {
                const url = buildInviteUrl(btn.dataset.email);
                try {
                    await navigator.clipboard.writeText(url);
                    window.showToast(tr('Ссылка скопирована', 'Invite link copied'), 'success');
                } catch (_) {
                    if (inviteLinkBox && inviteLinkInput) {
                        inviteLinkInput.value = url;
                        inviteLinkBox.classList.remove('is-hidden');
                    }
                }
            });
        });

        invitesListEl.querySelectorAll('.team-revoke-invite-btn').forEach((btn) => {
            btn.addEventListener('click', async () => {
                btn.disabled = true;
                try {
                    const { error } = await client.rpc('revoke_shop_invite', { p_invite_id: btn.dataset.id });
                    if (error) throw error;
                    window.showToast(tr('Приглашение отозвано', 'Invitation revoked'), 'success');
                    await loadTeamData();
                } catch (err) {
                    window.showToast(translateRpcError(err), 'error');
                    btn.disabled = false;
                }
            });
        });
    }

    function closeMemberModal() {
        if (!memberModal || memberModal.classList.contains('is-hidden')) return;
        editingMemberId = null;
        memberModal.classList.add('closing');
        modal?.querySelector('.modal-content')?.classList.remove('is-stacked-behind');
        if (modal) modal.inert = false;
        setTimeout(() => {
            memberModal.classList.add('is-hidden');
            memberModal.classList.remove('closing');
            memberModal.setAttribute('aria-hidden', 'true');
        }, 200);
    }

    let initialMemberFormSnapshot = null;

    function getMemberEditRole() {
        const checked = memberRoleRadios.find((r) => r.checked);
        return checked?.value === 'manager' ? 'manager' : 'cashier';
    }

    function setMemberEditRole(role) {
        const target = role === 'manager' ? 'manager' : 'cashier';
        memberRoleRadios.forEach((r) => {
            r.checked = r.value === target;
        });
    }

    function getMemberEditStatus() {
        const checked = memberStatusRadios.find((r) => r.checked);
        return checked?.value || 'active';
    }

    function setMemberEditStatus(status) {
        const target = ['active', 'suspended', 'revoked'].includes(status) ? status : 'active';
        memberStatusRadios.forEach((r) => {
            r.checked = r.value === target;
        });
    }

    function readMemberFormSnapshot() {
        const isOwner = state.role === 'owner';
        const role = isOwner ? getMemberEditRole() : '';
        const status = getMemberEditStatus();
        const allLocs = Boolean(isOwner && role === 'manager' && memberEditAllLocsCb?.checked);
        const activeLocIds = allLocs
            ? []
            : Array.from(memberEditLocsBox?.querySelectorAll('input[type="checkbox"]:checked') || []).map((el) => el.value).sort();
        const archivedLocIds = (isOwner && !allLocs && memberArchivedLocsWrap?.dataset.hasArchived === '1')
            ? Array.from(memberEditArchivedLocsBox?.querySelectorAll('input[type="checkbox"]:checked') || []).map((el) => el.value).sort()
            : null;
        return JSON.stringify({
            name: String(memberEditNameInput?.value || '').trim(),
            role,
            status,
            allLocs,
            activeLocIds,
            archivedLocIds,
        });
    }

    function syncMemberSaveState() {
        if (!memberSaveBtn) return;
        const nameOk = Boolean(String(memberEditNameInput?.value || '').trim());
        const isOwner = state.role === 'owner';
        const role = isOwner ? getMemberEditRole() : 'cashier';
        const status = getMemberEditStatus();
        const allLocs = Boolean(isOwner && role === 'manager' && memberEditAllLocsCb?.checked);
        const activeCount = memberEditLocsBox?.querySelectorAll('input[type="checkbox"]:checked').length || 0;
        const locOk = allLocs || status !== 'active' || activeCount > 0;
        const isDirty = initialMemberFormSnapshot !== null && readMemberFormSnapshot() !== initialMemberFormSnapshot;
        memberSaveBtn.disabled = !(nameOk && locOk && isDirty);
    }

    function syncMemberModalLocsVisibility() {
        const isOwner = state.role === 'owner';
        const isMgr = isOwner && getMemberEditRole() === 'manager';
        const allChecked = Boolean(isMgr && memberEditAllLocsCb?.checked);
        if (memberAllLocsCollapse) {
            memberAllLocsCollapse.classList.toggle('is-collapsed', !isMgr);
            memberAllLocsCollapse.inert = !isMgr;
        }
        if (!isMgr && memberEditAllLocsCb) memberEditAllLocsCb.checked = false;
        if (memberLocsCollapse) {
            memberLocsCollapse.classList.toggle('is-collapsed', allChecked);
            memberLocsCollapse.inert = allChecked;
        }
        const showArchived = Boolean(isOwner && memberArchivedLocsWrap?.dataset.hasArchived === '1' && !allChecked);
        memberArchivedLocsWrap?.classList.toggle('is-hidden', !showArchived);
        syncMemberSaveState();
    }

    function openMemberEditModal(member) {
        if (!memberModal || !member) return;
        const isOwner = state.role === 'owner';
        const locs = activeLocations();
        editingMemberId = String(member.id);

        if (memberModalTitle) memberModalTitle.textContent = tr('Редактировать сотрудника', 'Edit Employee');
        if (memberModalSubtitle) memberModalSubtitle.textContent = member.email || '';
        const nameLbl = document.getElementById('team-member-name-label');
        const roleLbl = document.getElementById('team-member-role-label');
        const statusLbl = document.getElementById('team-member-status-label');
        if (nameLbl) nameLbl.textContent = tr('Имя на чеках', 'Display name');
        if (roleLbl) roleLbl.textContent = tr('Роль', 'Role');
        if (statusLbl) statusLbl.textContent = tr('Статус', 'Status');
        const stActiveLbl = document.getElementById('team-member-status-active-lbl');
        const stPausedLbl = document.getElementById('team-member-status-paused-lbl');
        const stRevokedLbl = document.getElementById('team-member-status-revoked-lbl');
        if (stActiveLbl) stActiveLbl.textContent = tr('Активен', 'Active');
        if (stPausedLbl) stPausedLbl.textContent = tr('На паузе', 'Paused');
        if (stRevokedLbl) stRevokedLbl.textContent = tr('Отозван', 'Revoked');

        if (memberEditIdInput) memberEditIdInput.value = String(member.id);
        if (memberEditNameInput) memberEditNameInput.value = member.display_name || '';

        if (memberRoleWrap) memberRoleWrap.classList.toggle('is-hidden', !isOwner);
        setMemberEditRole(member.role === 'manager' ? 'manager' : 'cashier');

        const disableActive = !isOwner && member.status !== 'active';
        memberStatusRadios.forEach((r) => {
            if (r.value === 'active') {
                r.disabled = disableActive;
                r.closest('.team-status-option')?.classList.toggle('is-disabled', disableActive);
            }
        });
        setMemberEditStatus(member.status || 'active');

        if (memberEditAllLocsCb) memberEditAllLocsCb.checked = Boolean(member.all_locations && member.role === 'manager');
        const memberLocSet = new Set((member.location_ids || []).map(String));
        if (memberEditLocsBox) {
            memberEditLocsBox.innerHTML = renderLocationChecklistRows(locs, memberLocSet);
        }
        const memberArchivedLocs = (state.locations || []).filter((loc) => Boolean(loc.archived_at) && memberLocSet.has(String(loc.id)));
        if (memberArchivedLocsLabel) {
            memberArchivedLocsLabel.textContent = tr('Доступ к архивным точкам', 'Archived locations access');
        }
        if (memberArchivedLocsWrap && memberEditArchivedLocsBox) {
            const hasArch = isOwner && memberArchivedLocs.length > 0;
            memberArchivedLocsWrap.dataset.hasArchived = hasArch ? '1' : '0';
            if (hasArch) {
                const archNote = tr('Архив · история чеков и возвраты', 'Archived · receipt history & refunds');
                memberEditArchivedLocsBox.innerHTML = renderLocationChecklistRows(memberArchivedLocs, memberLocSet, { archivedNote: archNote });
            } else {
                memberEditArchivedLocsBox.innerHTML = '';
            }
        }
        syncMemberModalLocsVisibility();

        if (cancelMemberBtn) cancelMemberBtn.textContent = tr('Отмена', 'Cancel');
        if (memberSaveBtn) {
            memberSaveBtn.textContent = tr('Сохранить', 'Save');
        }
        initialMemberFormSnapshot = readMemberFormSnapshot();
        syncMemberSaveState();
        modal?.querySelector('.modal-content')?.classList.add('is-stacked-behind');
        if (modal) modal.inert = true;
        memberModal.classList.remove('closing', 'is-hidden');
        memberModal.setAttribute('aria-hidden', 'false');
        setTimeout(() => memberEditNameInput?.focus({ preventScroll: true }), 80);
    }

    memberRoleRadios.forEach((r) => r.addEventListener('change', syncMemberModalLocsVisibility));
    memberStatusRadios.forEach((r) => r.addEventListener('change', syncMemberSaveState));
    memberEditAllLocsCb?.addEventListener('change', syncMemberModalLocsVisibility);
    memberForm?.addEventListener('input', syncMemberSaveState);
    memberForm?.addEventListener('change', syncMemberSaveState);
    closeMemberModalBtn?.addEventListener('click', closeMemberModal);
    cancelMemberBtn?.addEventListener('click', closeMemberModal);
    memberModal?.addEventListener('click', (e) => {
        if (e.target === memberModal || e.target.classList.contains('modal-backdrop')) closeMemberModal();
    });

    memberForm?.addEventListener('submit', async (e) => {
        e.preventDefault();
        const memberId = String(memberEditIdInput?.value || '').trim();
        if (!memberId || !memberSaveBtn || memberSaveBtn.disabled) return;
        const isOwner = state.role === 'owner';
        const displayName = memberEditNameInput?.value?.trim() || '';
        const newRole = isOwner ? getMemberEditRole() : null;
        const newStatus = getMemberEditStatus();
        const allLocs = Boolean(isOwner && memberEditAllLocsCb?.checked && newRole === 'manager');
        const locIds = allLocs
            ? []
            : Array.from(memberEditLocsBox?.querySelectorAll('input[type="checkbox"]:checked') || []).map((el) => el.value);
        const archivedLocIds = (isOwner && !allLocs && memberArchivedLocsWrap?.dataset.hasArchived === '1')
            ? Array.from(memberEditArchivedLocsBox?.querySelectorAll('input[type="checkbox"]:checked') || []).map((el) => el.value)
            : null;

        memberSaveBtn.disabled = true;
        try {
            const { error } = await client.rpc('update_shop_member', {
                p_member_id: memberId,
                p_role: newRole,
                p_display_name: displayName || null,
                p_location_ids: allLocs ? [] : locIds,
                p_all_locations: allLocs,
                p_status: newStatus,
                p_archived_location_ids: archivedLocIds,
            });
            if (error) throw error;
            closeMemberModal();
            window.showToast(tr('Сотрудник обновлён', 'Employee updated'), 'success');
            await loadTeamData();
        } catch (err) {
            window.showToast(translateRpcError(err), 'error');
            memberSaveBtn.disabled = false;
        }
    });

    function renderMembers() {
        if (!membersListEl) return;
        const members = state.members || [];
        if (membersCountEl) membersCountEl.textContent = members.length > 0 ? `: ${members.length}` : '';
        if (staffActiveCountEl) staffActiveCountEl.textContent = `(${members.length})`;
        positionSubtabThumb(staffSubtabsWrap);
        const isOwner = state.role === 'owner';

        if (members.length === 0) {
            membersListEl.innerHTML = `<div class="team-empty-note">${escapeHtml(tr('Сотрудников пока нет', 'No team members yet'))}</div>`;
            return;
        }

        membersListEl.innerHTML = members.map((m) => {
            const locText = m.role === 'owner' || m.all_locations
                ? tr('Все точки', 'All locations')
                : (Array.isArray(m.location_ids) && m.location_ids.length
                    ? m.location_ids.map(locationNameById).join(', ')
                    : tr('Нет точек', 'No locations'));
            const canEdit = m.role !== 'owner' && m.can_manage !== false && (isOwner || m.role === 'cashier');
            const statusClass = m.status === 'active' ? 'is-active' : (m.status === 'suspended' ? 'is-paused' : 'is-revoked');
            const memberDisplayName = m.display_name || m.email || 'User';
            const initials = String(memberDisplayName)
                .trim()
                .split(/[\s@._-]+/)
                .filter(Boolean)
                .slice(0, 2)
                .map((part) => part[0])
                .join('')
                .toUpperCase() || '?';
            const metaRoleLoc = `${roleLabel(m.role)} · ${locText}`;

            return `<div class="team-row-card team-member-card${canEdit ? ' is-clickable' : ''}" data-member-id="${escapeHtml(m.id)}"${canEdit ? ` role="button" tabindex="0" aria-label="${escapeHtml(tr('Редактировать', 'Edit') + ': ' + memberDisplayName)}"` : ''}>
                <div class="team-member-avatar${m.role === 'owner' ? ' is-owner' : ''}" aria-hidden="true">${escapeHtml(initials)}</div>
                <div class="team-row-main">
                    <div class="team-row-title-line">
                        <strong>${escapeHtml(memberDisplayName)}</strong>
                        <span class="team-pill ${statusClass}">${escapeHtml(statusLabel(m.status))}</span>
                    </div>
                    <div class="team-row-meta team-member-meta-line">
                        <span class="team-member-role-loc">${escapeHtml(metaRoleLoc)}</span>
                        ${m.email ? `<span class="team-member-email">${escapeHtml(m.email)}</span>` : ''}
                    </div>
                </div>
                ${canEdit ? `<span class="team-member-chevron" aria-hidden="true"><i class="fa-solid fa-chevron-right"></i></span>` : ''}
            </div>`;
        }).join('');

        membersListEl.querySelectorAll('.team-member-card.is-clickable').forEach((card) => {
            const openEdit = () => {
                const member = (state.members || []).find((x) => String(x.id) === String(card.dataset.memberId));
                if (member) openMemberEditModal(member);
            };
            card.addEventListener('click', openEdit);
            card.addEventListener('keydown', (e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    openEdit();
                }
            });
        });
    }

    function applyLocationPhone(rawPhone) {
        if (!locPhoneCountry || !locPhoneInput) return;
        const shop = panelState.currentShop;
        const fallbackCountry = getDefaultPhoneCountry(shop?.country, bizLang());
        if (rawPhone) {
            const parsed = splitPhone(rawPhone, fallbackCountry);
            const code = parsed?.code || fallbackCountry;
            populateDialCodeSelect(locPhoneCountry, bizLang(), code);
            locPhoneCountry.value = code;
            locPhoneInput.value = parsed?.local || '';
            locPhonePair?.formatCurrent();
        } else {
            populateDialCodeSelect(locPhoneCountry, bizLang(), fallbackCountry);
            locPhoneCountry.value = fallbackCountry;
            locPhoneInput.value = '';
        }
        if (typeof CustomSelect !== 'undefined') {
            if (locPhoneCountry._cs) locPhoneCountry._cs.refresh();
            else if (locForm) CustomSelect.init(locForm);
        }
        locPhoneClear.sync();
    }

    const locTzInput = document.getElementById('team-loc-timezone');
    const locPhoneModeGroup = document.getElementById('team-loc-phone-mode-group');
    const locPhoneInheritPreview = document.getElementById('team-loc-phone-inherit-preview');
    const locPhoneCustomWrap = document.getElementById('team-loc-phone-custom-wrap');
    const locEmailModeGroup = document.getElementById('team-loc-email-mode-group');
    const locEmailInheritPreview = document.getElementById('team-loc-email-inherit-preview');
    const locEmailCustomWrap = document.getElementById('team-loc-email-custom-wrap');
    const locDefaultWrap = document.getElementById('team-loc-default-wrap');
    const locSetDefaultCb = document.getElementById('team-loc-set-default');
    const locLegalAddrPrompt = document.getElementById('team-loc-legal-addr-prompt');

    document.getElementById('team-loc-dismiss-legal-btn')?.addEventListener('click', () => {
        locLegalAddrPrompt?.classList.add('is-hidden');
    });
    document.getElementById('team-loc-open-legal-btn')?.addEventListener('click', () => {
        locLegalAddrPrompt?.classList.add('is-hidden');
        close();
        window.dispatchEvent(new CustomEvent('open-business-settings', { detail: { tab: 'legal' } }));
    });

    let editingLocOriginalPhoneMode = null;
    let editingLocOriginalEmailMode = null;
    let locPhoneModeTouched = false;
    let locEmailModeTouched = false;
    let initialLocFormSnapshot = null;

    function getSelectedLocMode(groupEl) {
        return groupEl?.querySelector('input[type="radio"]:checked')?.value || 'inherit';
    }

    function setSelectedLocMode(groupEl, mode) {
        const target = (mode === 'custom' || mode === 'hidden') ? mode : 'inherit';
        const radio = groupEl?.querySelector(`input[type="radio"][value="${target}"]`);
        if (radio) radio.checked = true;
        if (groupEl) groupEl.dataset.mode = target;
    }

    function readLocationFormSnapshot() {
        return JSON.stringify({
            name: String(locNameInput?.value || '').trim(),
            prefix: String(locPrefixInput?.value || '').trim().toUpperCase(),
            address: String(locAddrInput?.value || '').trim(),
            timezone: String(locTzInput?.value || '').trim(),
            phoneMode: getSelectedLocMode(locPhoneModeGroup),
            phoneCountry: String(locPhoneCountry?.value || '').trim(),
            phone: String(locPhoneInput?.value || '').trim(),
            emailMode: getSelectedLocMode(locEmailModeGroup),
            email: String(locEmailInput?.value || '').trim().toLowerCase(),
            setDefault: Boolean(locSetDefaultCb?.checked),
        });
    }

    function syncLocationSubmitState() {
        if (!locSubmitBtn) return;
        const isEdit = Boolean(String(locIdInput?.value || '').trim());
        const nameOk = Boolean(String(locNameInput?.value || '').trim());
        const addressOk = Boolean(String(locAddrInput?.value || '').trim());
        const pMode = getSelectedLocMode(locPhoneModeGroup);
        const eMode = getSelectedLocMode(locEmailModeGroup);
        const phoneOk = pMode !== 'custom' || Boolean(String(locPhoneInput?.value || '').trim());
        const emailOk = eMode !== 'custom' || Boolean(String(locEmailInput?.value || '').trim());
        const requiredOk = nameOk && addressOk && phoneOk && emailOk;
        const isDirty = !isEdit || (initialLocFormSnapshot !== null && readLocationFormSnapshot() !== initialLocFormSnapshot);
        locSubmitBtn.disabled = !(requiredOk && isDirty);
    }

    function revealLocModeEl(el) {
        if (!el || el.classList.contains('is-hidden')) return;
        el.classList.remove('loc-mode-reveal');
        void el.offsetWidth;
        el.classList.add('loc-mode-reveal');
    }

    function syncLocationContactModes({ animatePhone = false, animateEmail = false } = {}) {
        const shop = panelState.currentShop;
        const pMode = getSelectedLocMode(locPhoneModeGroup);
        const eMode = getSelectedLocMode(locEmailModeGroup);
        if (locPhoneModeGroup) locPhoneModeGroup.dataset.mode = pMode;
        if (locEmailModeGroup) locEmailModeGroup.dataset.mode = eMode;
        locPhoneCustomWrap?.classList.toggle('is-hidden', pMode !== 'custom');
        locPhoneInheritPreview?.classList.toggle('is-hidden', pMode === 'custom');
        if (locPhoneInheritPreview) {
            if (pMode === 'hidden') {
                locPhoneInheritPreview.textContent = (typeof window.t === 'function' && window.t('loc_phone_hidden_hint') !== 'loc_phone_hidden_hint')
                    ? window.t('loc_phone_hidden_hint')
                    : tr('Телефон скрыт и не будет отображаться на новых чеках', 'Hidden — phone will not appear on new receipts');
            } else {
                locPhoneInheritPreview.textContent = shop?.contact_phone
                    ? `${shop.contact_phone} · ${tr('Наследуется от бизнеса', 'Using business phone')}`
                    : tr('Телефон бизнеса не указан', 'No business phone set');
            }
        }
        if (animatePhone) revealLocModeEl(pMode === 'custom' ? locPhoneCustomWrap : locPhoneInheritPreview);
        locEmailCustomWrap?.classList.toggle('is-hidden', eMode !== 'custom');
        locEmailInheritPreview?.classList.toggle('is-hidden', eMode === 'custom');
        if (locEmailInheritPreview) {
            if (eMode === 'hidden') {
                locEmailInheritPreview.textContent = (typeof window.t === 'function' && window.t('loc_email_hidden_hint') !== 'loc_email_hidden_hint')
                    ? window.t('loc_email_hidden_hint')
                    : tr('Email скрыт и не будет отображаться на новых чеках', 'Hidden — email will not appear on new receipts');
            } else {
                locEmailInheritPreview.textContent = shop?.contact_email
                    ? `${shop.contact_email} · ${tr('Наследуется от бизнеса', 'Using business email')}`
                    : tr('Email бизнеса не указан', 'No business email set');
            }
        }
        if (animateEmail) revealLocModeEl(eMode === 'custom' ? locEmailCustomWrap : locEmailInheritPreview);
        syncLocationSubmitState();
    }

    locPhoneModeGroup?.addEventListener('change', () => {
        locPhoneModeTouched = true;
        syncLocationContactModes({ animatePhone: true });
    });
    locEmailModeGroup?.addEventListener('change', () => {
        locEmailModeTouched = true;
        syncLocationContactModes({ animateEmail: true });
    });
    locForm?.addEventListener('input', syncLocationSubmitState);
    locForm?.addEventListener('change', syncLocationSubmitState);

    const locSubtabsWrap = document.getElementById('team-loc-subtabs');
    const locSubtabBtns = modal ? Array.from(modal.querySelectorAll('[data-loc-subtab]')) : [];
    const locActiveCountEl = document.getElementById('team-loc-active-count');
    const locArchivedCountEl = document.getElementById('team-loc-archived-count');
    const locPrefixConflictEl = document.getElementById('team-loc-prefix-conflict');
    const locPrefixLockedHint = document.getElementById('team-loc-prefix-locked-hint');
    let activeLocSubtab = 'active';

    function setLocSubtab(subtab) {
        const next = subtab === 'archived' ? 'archived' : 'active';
        const prev = activeLocSubtab;
        const dirClass = prev !== next ? (next === 'archived' ? 'is-dir-right' : 'is-dir-left') : '';
        activeLocSubtab = next;
        locSubtabBtns.forEach((btn) => {
            const on = btn.dataset.locSubtab === activeLocSubtab;
            btn.classList.toggle('is-active', on);
            btn.setAttribute('aria-selected', String(on));
        });
        positionSubtabThumb(locSubtabsWrap);
        renderLocations();
        if (dirClass && locationsListEl) {
            locationsListEl.classList.remove('is-dir-left', 'is-dir-right');
            void locationsListEl.offsetWidth;
            locationsListEl.classList.add(dirClass);
            locationsListEl.addEventListener('animationend', () => {
                locationsListEl.classList.remove('is-dir-left', 'is-dir-right');
            }, { once: true });
        }
    }

    locSubtabBtns.forEach((btn) => {
        btn.addEventListener('click', () => setLocSubtab(btn.dataset.locSubtab));
    });

    const restoreLocModal = document.getElementById('restore-location-modal');
    const restoreLocBody = document.getElementById('restore-location-body');
    const closeRestoreLocBtn = document.getElementById('close-restore-loc-modal');
    const cancelRestoreLocBtn = document.getElementById('cancel-restore-loc-btn');
    const confirmRestoreLocBtn = document.getElementById('confirm-restore-loc-btn');
    let restoreInFlight = false;
    let restoreModalCleanup = null;

    let restoreReturnFocusEl = null;

    function closeRestoreLocationModal() {
        if (!restoreLocModal || restoreLocModal.classList.contains('is-hidden') || restoreLocModal.classList.contains('closing')) return;
        modal?.querySelector('.modal-content')?.classList.remove('is-stacked-behind');
        if (modal) modal.inert = false;
        restoreLocModal.classList.add('closing');
        const returnFocusTo = restoreReturnFocusEl;
        restoreReturnFocusEl = null;
        setTimeout(() => {
            restoreLocModal.classList.remove('closing');
            restoreLocModal.classList.add('is-hidden');
            restoreLocModal.setAttribute('aria-hidden', 'true');
            if (restoreModalCleanup) {
                restoreModalCleanup();
                restoreModalCleanup = null;
            }
            if (returnFocusTo && typeof returnFocusTo.focus === 'function' && document.contains(returnFocusTo)) {
                returnFocusTo.focus();
            }
        }, 180);
    }

    function openRestoreLocationConfirmModal({ loc, inactiveTermsCount, directStaff, allLocStaff, triggerBtn, onConfirm }) {
        if (!restoreLocModal || !restoreLocBody || !confirmRestoreLocBtn) {
            return;
        }
        if (restoreModalCleanup) {
            restoreModalCleanup();
            restoreModalCleanup = null;
        }
        restoreReturnFocusEl = triggerBtn || document.activeElement || null;

        const nextSeq = Number(loc.next_receipt_seq || 1);
        const numberingHtml = loc.receipt_prefix ? `
            <div class="restore-loc-section">
                <div class="restore-loc-section-label">${escapeHtml(tr('Нумерация чеков', 'Receipt numbering'))}</div>
                <div class="restore-loc-mono">${escapeHtml(
                    nextSeq > 1
                        ? `${loc.receipt_prefix}-${String(nextSeq - 1).padStart(4, '0')} → ${loc.receipt_prefix}-${String(nextSeq).padStart(4, '0')}`
                        : `${loc.receipt_prefix}-${String(nextSeq).padStart(4, '0')}`
                )}</div>
            </div>` : '';

        const formatRuRegisterCount = (n) => {
            const mod10 = n % 10;
            const mod100 = n % 100;
            if (mod10 === 1 && mod100 !== 11) return `${n} касса останется деактивированной до вашего решения.`;
            if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return `${n} кассы останутся деактивированными до вашего решения.`;
            return `${n} касс останутся деактивированными до вашего решения.`;
        };
        const registersHtml = inactiveTermsCount > 0 ? `
            <div class="restore-loc-section">
                <div class="restore-loc-section-label">${escapeHtml(tr('Кассы', 'Registers'))}</div>
                <p class="restore-loc-text">${escapeHtml(isRu()
                    ? formatRuRegisterCount(inactiveTermsCount)
                    : (inactiveTermsCount === 1
                        ? '1 register will remain inactive until you enable it.'
                        : `${inactiveTermsCount} registers will remain inactive until you enable them.`))}</p>
            </div>` : '';

        const staffRowsHtml = directStaff.map((m) => `
            <div class="restore-loc-staff-row">
                <span>${escapeHtml(m.display_name || m.email || 'Staff')}</span>
                <span class="restore-loc-staff-role">${escapeHtml(roleLabel(m.role))}</span>
            </div>`).join('');

        const totalStaffCount = directStaff.length + allLocStaff.length;
        const staffHtml = totalStaffCount > 0 ? `
            <div class="restore-loc-section">
                <div class="restore-loc-section-label">${escapeHtml(tr('Доступ сотрудников', 'Staff access'))} (${directStaff.length})</div>
                ${directStaff.length > 0 ? `
                    <p class="restore-loc-text">${escapeHtml(tr(
                        'Следующие сотрудники снова смогут выдавать чеки в этой точке:',
                        'The following employees will be able to issue new receipts at this location again:'
                    ))}</p>
                    <div class="restore-loc-staff-list">${staffRowsHtml}</div>` : ''}
                ${allLocStaff.length > 0 ? `
                    <p class="restore-loc-subnote">${escapeHtml(isRu()
                        ? `Также доступ ко всем точкам есть у ${allLocStaff.length} сотр.`
                        : `${allLocStaff.length} ${allLocStaff.length === 1 ? 'employee has' : 'employees have'} access to all locations.`)}</p>` : ''}
            </div>` : '';

        restoreLocBody.innerHTML = `
            <div class="restore-loc-summary">
                <strong>${escapeHtml(loc.name)}</strong>
                ${loc.address ? `<span>${escapeHtml(loc.address)}</span>` : ''}
            </div>
            ${numberingHtml}
            ${registersHtml}
            ${staffHtml}
            <p class="restore-loc-footnote">${escapeHtml(tr(
                'Существующие чеки и история операций останутся без изменений.',
                'Existing receipts and transaction history will remain unchanged.'
            ))}</p>`;

        confirmRestoreLocBtn.disabled = false;
        const confirmLabel = tr('Восстановить точку', 'Restore location');
        confirmRestoreLocBtn.innerHTML = `<i class="fa-solid fa-rotate-left"></i> <span>${escapeHtml(confirmLabel)}</span>`;

        const handleConfirm = async () => {
            if (confirmRestoreLocBtn.disabled) return;
            confirmRestoreLocBtn.disabled = true;
            confirmRestoreLocBtn.innerHTML = '<i class="fa-solid fa-circle-notch fa-spin"></i>';
            try {
                await onConfirm();
                closeRestoreLocationModal();
            } catch (err) {
                window.showToast(translateRpcError(err), 'error');
                confirmRestoreLocBtn.disabled = false;
                confirmRestoreLocBtn.innerHTML = `<i class="fa-solid fa-rotate-left"></i> <span>${escapeHtml(confirmLabel)}</span>`;
            }
        };

        const handleCancel = () => closeRestoreLocationModal();
        const handleOutside = (e) => {
            if (e.target === restoreLocModal || e.target.classList.contains('modal-backdrop')) handleCancel();
        };

        confirmRestoreLocBtn.addEventListener('click', handleConfirm);
        cancelRestoreLocBtn?.addEventListener('click', handleCancel);
        closeRestoreLocBtn?.addEventListener('click', handleCancel);
        restoreLocModal.addEventListener('click', handleOutside);

        restoreModalCleanup = () => {
            confirmRestoreLocBtn.removeEventListener('click', handleConfirm);
            cancelRestoreLocBtn?.removeEventListener('click', handleCancel);
            closeRestoreLocBtn?.removeEventListener('click', handleCancel);
            restoreLocModal.removeEventListener('click', handleOutside);
        };

        modal?.querySelector('.modal-content')?.classList.add('is-stacked-behind');
        if (modal) modal.inert = true;
        restoreLocModal.classList.remove('is-hidden');
        restoreLocModal.setAttribute('aria-hidden', 'false');
        requestAnimationFrame(() => {
            (cancelRestoreLocBtn || confirmRestoreLocBtn)?.focus?.();
        });
    }

    async function handleRestoreLocation(locationId, triggerBtn = null) {
        const shopId = panelState.currentShop?.id;
        if (!locationId || !shopId || restoreInFlight) return;
        restoreInFlight = true;
        if (triggerBtn) triggerBtn.disabled = true;

        try {
            // Always fetch fresh location, staff, and register state before showing confirmation
            const [teamRes, termsRes] = await Promise.all([
                client.rpc('get_shop_team_and_locations', { p_shop_id: shopId }),
                client.from('pos_terminals').select('id, location_id, is_active').eq('shop_id', shopId),
            ]);
            if (teamRes.error || !teamRes.data) {
                throw teamRes.error || new Error('FAILED_TO_LOAD_LOCATION');
            }
            if (termsRes.error || !Array.isArray(termsRes.data)) {
                throw new Error('REGISTER_INFO_UNAVAILABLE');
            }
            const freshLocations = Array.isArray(teamRes.data.locations) ? teamRes.data.locations : [];
            const freshMembers = Array.isArray(teamRes.data.members) ? teamRes.data.members : [];
            const freshTerms = termsRes.data;

            state.locations = freshLocations;
            state.members = freshMembers;
            if (Array.isArray(teamRes.data.invites)) state.invites = teamRes.data.invites;
            if (Array.isArray(teamRes.data.audit_log)) state.audit_log = teamRes.data.audit_log;

            const loc = freshLocations.find((l) => String(l.id) === String(locationId));
            if (!loc) {
                throw new Error('LOCATION_NOT_FOUND_OR_FORBIDDEN');
            }
            if (!loc.archived_at) {
                // Already restored in another tab — refresh UI without calling RPC again
                needsContextRefresh = true;
                locPrefixConflictEl?.classList.add('is-hidden');
                activeLocSubtab = 'active';
                renderLocations();
                renderAuditLog();
                window.showToast(tr('Эта точка уже активна', 'This location is already active'), 'info');
                return;
            }

            const inactiveTermsCount = freshTerms.filter((t) => String(t.location_id || '') === String(locationId)).length;
            const activeMembers = freshMembers.filter((m) => m.status === 'active' && m.role !== 'owner');
            const directStaff = activeMembers.filter((m) => !m.all_locations && Array.isArray(m.location_ids) && m.location_ids.some((id) => String(id) === String(locationId)));
            const allLocStaff = activeMembers.filter((m) => Boolean(m.all_locations));

            openRestoreLocationConfirmModal({
                loc,
                inactiveTermsCount,
                directStaff,
                allLocStaff,
                triggerBtn,
                onConfirm: async () => {
                    const { error } = await client.rpc('restore_shop_location', { p_location_id: locationId });
                    if (error) throw error;
                    needsContextRefresh = true;
                    locPrefixConflictEl?.classList.add('is-hidden');
                    resetLocationForm();
                    setLocFormOpen(false);
                    activeLocSubtab = 'active';
                    panelState.syncPosSelect?.();
                    window.showToast(
                        (typeof window.t === 'function' && window.t('loc_restored_toast') !== 'loc_restored_toast')
                            ? window.t('loc_restored_toast')
                            : tr('Точка восстановлена. Кассы остаются деактивированными до вашего решения.', 'Location restored. Registers stay deactivated until you enable them.'),
                        'success'
                    );
                    await loadTeamData();
                },
            });
        } catch (err) {
            window.showToast(translateRpcError(err), 'error');
        } finally {
            restoreInFlight = false;
            if (triggerBtn) triggerBtn.disabled = false;
        }
    }

    function resetLocationForm() {
        if (!locForm) return;
        locForm.reset();
        if (locIdInput) locIdInput.value = '';
        if (locTzInput) {
            populateTimezoneSelect(locTzInput, {
                currentValue: '',
                emptyLabel: tr('Наследовать от бизнеса', 'Inherit from business'),
                container: locForm,
            });
        }
        if (locEmailInput) locEmailInput.value = '';
        if (locPrefixInput) locPrefixInput.disabled = false;
        locPrefixLockedHint?.classList.add('is-hidden');
        locPrefixConflictEl?.classList.add('is-hidden');
        editingLocOriginalPhoneMode = null;
        editingLocOriginalEmailMode = null;
        locPhoneModeTouched = false;
        locEmailModeTouched = false;
        locEmailClear.sync();
        applyLocationPhone('');
        setSelectedLocMode(locPhoneModeGroup, 'inherit');
        setSelectedLocMode(locEmailModeGroup, 'inherit');
        if (locSetDefaultCb) locSetDefaultCb.checked = false;
        locDefaultWrap?.classList.add('is-hidden');
        syncLocationContactModes();
        if (locSubmitLabel) locSubmitLabel.textContent = tr('Добавить точку', 'Add Location');
        if (!locModal) locCancelEditBtn?.classList.add('is-hidden');
        locOrphanAlert?.classList.add('is-hidden');
        initialLocFormSnapshot = null;
        syncLocationSubmitState();
    }

    function countEmployeesForLocation(locId) {
        return (state.members || []).filter((m) => {
            if (m.status !== 'active') return false;
            if (m.role === 'owner' || m.all_locations) return true;
            return Array.isArray(m.location_ids) && m.location_ids.some((id) => String(id) === String(locId));
        }).length;
    }

    function formatArchivedDate(iso) {
        if (!iso) return '';
        const d = new Date(iso);
        if (Number.isNaN(d.getTime())) return '';
        try {
            return new Intl.DateTimeFormat(isRu() ? 'ru-RU' : 'en-GB', {
                day: 'numeric',
                month: 'long',
                year: 'numeric',
            }).format(d);
        } catch (_) {
            return d.toISOString().slice(0, 10);
        }
    }

    function renderLocations() {
        if (!locationsListEl) return;
        const locs = state.locations || [];
        const activeLocs = locs.filter((l) => !l.archived_at);
        const archivedLocs = locs.filter((l) => Boolean(l.archived_at));
        const activeCount = activeLocs.length;
        if (locationsCountEl) locationsCountEl.textContent = activeCount > 0 ? `: ${activeCount}` : '';

        if (locActiveCountEl) locActiveCountEl.textContent = `(${activeCount})`;
        if (locArchivedCountEl) locArchivedCountEl.textContent = `(${archivedLocs.length})`;
        if (locSubtabsWrap) {
            locSubtabsWrap.classList.toggle('is-hidden', archivedLocs.length === 0);
        }
        if (archivedLocs.length === 0 && activeLocSubtab === 'archived') {
            activeLocSubtab = 'active';
        }
        locSubtabBtns.forEach((btn) => {
            const on = btn.dataset.locSubtab === activeLocSubtab;
            btn.classList.toggle('is-active', on);
            btn.setAttribute('aria-selected', String(on));
        });
        positionSubtabThumb(locSubtabsWrap);

        const visibleLocs = activeLocSubtab === 'archived' ? archivedLocs : activeLocs;

        if (visibleLocs.length === 0) {
            locationsListEl.innerHTML = `<div class="team-empty-note">${escapeHtml(
                activeLocSubtab === 'archived'
                    ? tr('Архивных точек нет', 'No archived locations')
                    : tr('Точек пока нет', 'No locations yet')
            )}</div>`;
            return;
        }

        const isOwner = state.role === 'owner';

        locationsListEl.innerHTML = visibleLocs.map((loc) => {
            const isArchived = Boolean(loc.archived_at);
            const nextSeq = Number(loc.next_receipt_seq || 1);
            const prefixSample = loc.receipt_prefix ? `${loc.receipt_prefix}-${String(nextSeq).padStart(4, '0')}` : '';
            const lastReceiptCode = (loc.receipt_prefix && nextSeq > 1)
                ? `${loc.receipt_prefix}-${String(nextSeq - 1).padStart(4, '0')}`
                : '';
            const empCount = !isArchived ? countEmployeesForLocation(loc.id) : 0;
            const empText = empCount > 0
                ? (bizLang() === 'ru' ? `${empCount} сотр.` : `${empCount} ${empCount === 1 ? 'employee' : 'employees'}`)
                : '';
            const effPhone = loc.effective_phone ?? loc.contact_phone;
            const effEmail = loc.effective_email ?? loc.contact_email;
            const phoneInherited = (loc.phone_mode === 'inherit') && effPhone;
            const emailInherited = (loc.email_mode === 'inherit') && effEmail;
            const archivedDateStr = isArchived ? formatArchivedDate(loc.archived_at) : '';
            const restoreLabel = (typeof window.t === 'function' && window.t('loc_restore_btn') !== 'loc_restore_btn')
                ? window.t('loc_restore_btn')
                : tr('Восстановить', 'Restore');
            return `<div class="team-row-card ${isArchived ? 'is-archived' : ''}" data-loc-id="${escapeHtml(loc.id)}">
                <div class="team-row-main">
                    <div class="team-row-title-line">
                        <strong>${escapeHtml(loc.name)}</strong>
                        ${loc.is_default ? `<span class="team-pill is-active">${escapeHtml(tr('Основная', 'Default'))}</span>` : ''}
                        ${!isArchived && prefixSample ? `<span class="team-pill is-role">${escapeHtml(prefixSample)}</span>` : ''}
                        ${isArchived ? `<span class="team-pill is-revoked">${escapeHtml(tr('Архив', 'Archived'))}</span>` : ''}
                    </div>
                    <div class="team-row-meta">
                        ${loc.address ? `<span><i class="fa-solid fa-location-dot"></i> ${escapeHtml(loc.address)}</span>` : ''}
                        ${isArchived && loc.receipt_prefix ? `<span><i class="fa-solid fa-hashtag"></i> ${escapeHtml(tr('Префикс', 'Prefix'))}: ${escapeHtml(loc.receipt_prefix)}</span>` : ''}
                        ${isArchived && lastReceiptCode ? `<span><i class="fa-solid fa-receipt"></i> ${escapeHtml(tr('Последний чек', 'Last receipt'))}: ${escapeHtml(lastReceiptCode)}</span>` : ''}
                        ${isArchived && archivedDateStr ? `<span><i class="fa-regular fa-calendar"></i> ${escapeHtml(tr('В архиве с', 'Archived'))}: ${escapeHtml(archivedDateStr)}</span>` : ''}
                        ${empText ? `<span><i class="fa-regular fa-user"></i> ${escapeHtml(empText)}</span>` : ''}
                        ${!isArchived && effPhone ? `<span><i class="fa-solid fa-phone"></i> ${escapeHtml(effPhone)}${phoneInherited ? ` <em class="loc-inherited-tag">${escapeHtml(tr('общий', 'inherited'))}</em>` : ''}</span>` : ''}
                        ${!isArchived && effEmail ? `<span><i class="fa-regular fa-envelope"></i> ${escapeHtml(effEmail)}${emailInherited ? ` <em class="loc-inherited-tag">${escapeHtml(tr('общий', 'inherited'))}</em>` : ''}</span>` : ''}
                    </div>
                </div>
                ${!isArchived ? `<div class="team-row-actions">
                    <button type="button" class="btn btn-outline btn-sm team-edit-loc-btn" data-id="${escapeHtml(loc.id)}">
                        <i class="fa-solid fa-pen"></i>
                    </button>
                    ${activeCount > 1 ? `<button type="button" class="btn btn-outline btn-sm is-danger team-archive-loc-btn" data-id="${escapeHtml(loc.id)}">
                        ${escapeHtml(tr('В архив', 'Archive'))}
                    </button>` : ''}
                </div>` : (isOwner ? `<div class="team-row-actions">
                    <button type="button" class="btn btn-outline btn-sm team-restore-loc-btn" data-id="${escapeHtml(loc.id)}">
                        <i class="fa-solid fa-rotate-left"></i> ${escapeHtml(restoreLabel)}
                    </button>
                </div>` : '')}
            </div>`;
        }).join('');

        locationsListEl.querySelectorAll('.team-restore-loc-btn').forEach((btn) => {
            btn.addEventListener('click', () => { void handleRestoreLocation(btn.dataset.id, btn); });
        });

        locationsListEl.querySelectorAll('.team-edit-loc-btn').forEach((btn) => {
            btn.addEventListener('click', () => {
                const loc = locs.find((l) => String(l.id) === String(btn.dataset.id));
                if (!loc) return;
                if (locIdInput) locIdInput.value = loc.id;
                if (locNameInput) locNameInput.value = loc.name || '';
                if (locAddrInput) locAddrInput.value = loc.address || '';
                if (locTzInput) {
                    populateTimezoneSelect(locTzInput, {
                        currentValue: loc.timezone || '',
                        emptyLabel: tr('Наследовать от бизнеса', 'Inherit from business'),
                        container: locForm,
                    });
                }
                editingLocOriginalPhoneMode = loc.phone_mode || 'inherit';
                editingLocOriginalEmailMode = loc.email_mode || 'inherit';
                locPhoneModeTouched = false;
                locEmailModeTouched = false;
                setSelectedLocMode(locPhoneModeGroup, loc.phone_mode || 'inherit');
                setSelectedLocMode(locEmailModeGroup, loc.email_mode || 'inherit');
                applyLocationPhone(loc.phone_mode === 'custom' ? (loc.contact_phone || '') : '');
                if (locEmailInput) locEmailInput.value = loc.email_mode === 'custom' ? (loc.contact_email || '') : '';
                locEmailClear.sync();
                syncLocationContactModes();
                const prefixLocked = Boolean(loc.receipt_prefix && Number(loc.next_receipt_seq || 1) > 1);
                if (locPrefixInput) {
                    locPrefixInput.value = loc.receipt_prefix || '';
                    locPrefixInput.disabled = prefixLocked;
                }
                locPrefixLockedHint?.classList.toggle('is-hidden', !prefixLocked);
                locPrefixConflictEl?.classList.add('is-hidden');
                if (locSetDefaultCb) locSetDefaultCb.checked = false;
                locDefaultWrap?.classList.toggle('is-hidden', Boolean(loc.is_default));
                if (locSubmitLabel) locSubmitLabel.textContent = tr('Сохранить точку', 'Save Location');
                locOrphanAlert?.classList.add('is-hidden');
                locLegalAddrPrompt?.classList.add('is-hidden');
                initialLocFormSnapshot = readLocationFormSnapshot();
                syncLocationSubmitState();
                setLocFormOpen(true, { isEdit: true });
                setTimeout(() => { locNameInput?.focus?.(); }, 80);
            });
        });

        locationsListEl.querySelectorAll('.team-archive-loc-btn').forEach((btn) => {
            btn.addEventListener('click', async () => {
                locOrphanAlert?.classList.add('is-hidden');
                const locId = btn.dataset.id;
                const targetLoc = (state.locations || []).find((l) => String(l.id) === String(locId || ''));
                const locName = targetLoc?.name || tr('эту точку', 'this location');
                const activeTermsInLoc = (Array.isArray(panelState.currentTerminals) ? panelState.currentTerminals : [])
                    .filter((t) => t.is_active !== false && String(t.location_id || '') === String(locId || ''));
                const count = activeTermsInLoc.length;
                const ruRegAcc = (n) => {
                    const m10 = n % 10;
                    const m100 = n % 100;
                    if (m10 === 1 && m100 !== 11) return `${n} кассу`;
                    if (m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14)) return `${n} кассы`;
                    return `${n} касс`;
                };
                const confirmMsg = count > 0
                    ? (isRu()
                        ? `Архивация точки «${locName}» деактивирует ${ruRegAcc(count)}. История чеков сохранится, а точку можно будет восстановить позже.`
                        : `Archiving "${locName}" will also deactivate its ${count === 1 ? '1 register' : `${count} registers`}. Receipt history stays intact and you can restore the location later.`)
                    : (isRu()
                        ? `Архивировать точку «${locName}»? Новые чеки в ней нельзя будет выписывать, но история чеков сохранится и точку можно будет восстановить позже.`
                        : `Archive "${locName}"? New receipts cannot be issued here, but receipt history stays intact and you can restore the location later.`);
                const confirmed = typeof window.valuonConfirm === 'function'
                    ? await window.valuonConfirm({
                        title: tr('Архивировать точку?', 'Archive location?'),
                        message: confirmMsg,
                        confirmLabel: tr('Архивировать', 'Archive'),
                        danger: true,
                    })
                    : (typeof window.confirm === 'function' ? window.confirm(confirmMsg) : true);
                if (!confirmed) return;
                btn.disabled = true;
                try {
                    const { error } = await client.rpc('archive_shop_location', { p_location_id: locId });
                    if (error) {
                        if (String(error.message || '').includes('LOCATION_HAS_ORPHANED_STAFF')) {
                            let orphans = [];
                            try { orphans = JSON.parse(error.details || '[]'); } catch (_) { }
                            if (locOrphanAlert) {
                                const listHtml = orphans.map((o) => `<li><strong>${escapeHtml(o.display_name)}</strong> — ${escapeHtml(roleLabel(o.role))}</li>`).join('');
                                locOrphanAlert.innerHTML = `<div class="team-orphan-title">
                                        <i class="fa-solid fa-triangle-exclamation"></i>
                                        ${escapeHtml(tr(
                                            `Нельзя архивировать: ${orphans.length} сотр. останутся без точки`,
                                            `Cannot archive: ${orphans.length === 1 ? '1 employee' : `${orphans.length} employees`} would lose access`
                                        ))}
                                    </div>
                                    ${listHtml ? `<ul>${listHtml}</ul>` : ''}
                                    <p>${escapeHtml(tr(
                                        'Сначала переведите этих сотрудников в другую точку во вкладке «Сотрудники».',
                                        'Please reassign these employees to another location in the Staff tab first.'
                                    ))}</p>`;
                                locOrphanAlert.classList.remove('is-hidden');
                            }
                            btn.disabled = false;
                            return;
                        }
                        throw error;
                    }
                    // Immediately reflect deactivated registers in local panel state
                    if (Array.isArray(panelState.currentTerminals)) {
                        panelState.currentTerminals.forEach((t) => {
                            if (String(t.location_id || '') === String(locId || '')) {
                                t.is_active = false;
                            }
                        });
                        panelState.syncPosSelect?.();
                    }
                    needsContextRefresh = true;
                    window.showToast(tr('Точка архивирована (история чеков сохранена)', 'Location archived (receipt history preserved)'), 'success');
                    await loadTeamData();
                } catch (err) {
                    window.showToast(translateRpcError(err), 'error');
                    btn.disabled = false;
                }
            });
        });
    }

    function renderAuditLog() {
        if (!auditListEl) return;
        const rows = state.audit_log || [];
        if (rows.length === 0) {
            auditListEl.innerHTML = `<div class="team-empty-note">${escapeHtml(tr('Записей в журнале пока нет', 'No audit events yet'))}</div>`;
            return;
        }
        const actionLabels = isRu()
            ? {
                shop_created: 'Создан бизнес',
                business_profile_updated: 'Обновлён профиль бизнеса',
                business_contacts_updated: 'Обновлены контакты бизнеса',
                legal_name_updated: 'Изменено юр. название',
                registered_address_updated: 'Изменён юр. адрес',
                tax_details_updated: 'Обновлены налоговые реквизиты',
                legal_profile_updated: 'Обновлён юридический профиль',
                location_created: 'Создана точка',
                location_updated: 'Обновлена точка',
                location_address_updated: 'Изменён адрес точки',
                location_contacts_updated: 'Обновлены контакты точки',
                location_contact_mode_updated: 'Изменён режим контактов точки',
                default_location_changed: 'Изменена основная точка',
                location_archived: 'Архивирована точка',
                location_restored: 'Восстановлена точка',
                member_invited: 'Отправлено приглашение',
                invite_created: 'Отправлено приглашение',
                invite_accepted: 'Принято приглашение',
                invite_revoked: 'Отозвано приглашение',
                member_updated: 'Обновлён сотрудник',
                member_revoked: 'Отозван доступ сотрудника',
                pos_terminal_created: 'Добавлена касса',
                pos_terminal_updated: 'Обновлена касса',
                pos_terminal_deactivated: 'Деактивирована касса',
                pos_terminal_activated: 'Активирована касса',
                pos_terminal_deleted: 'Удалена касса',
            }
            : {
                shop_created: 'Business created',
                business_profile_updated: 'Business profile updated',
                business_contacts_updated: 'Business contacts updated',
                legal_name_updated: 'Legal name updated',
                registered_address_updated: 'Registered address updated',
                tax_details_updated: 'Tax details updated',
                legal_profile_updated: 'Legal profile updated',
                location_created: 'Location created',
                location_updated: 'Location updated',
                location_address_updated: 'Location address updated',
                location_contacts_updated: 'Location contacts updated',
                location_contact_mode_updated: 'Location contact mode updated',
                default_location_changed: 'Default location changed',
                location_archived: 'Location archived',
                location_restored: 'Location restored',
                member_invited: 'Invite sent',
                invite_created: 'Invite created',
                invite_accepted: 'Invite accepted',
                invite_revoked: 'Invite revoked',
                member_updated: 'Employee updated',
                member_revoked: 'Employee revoked',
                pos_terminal_created: 'Cash register added',
                pos_terminal_updated: 'Cash register updated',
                pos_terminal_deactivated: 'Cash register deactivated',
                pos_terminal_activated: 'Cash register activated',
                pos_terminal_deleted: 'Cash register deleted',
            };

        auditListEl.innerHTML = rows.map((row) => {
            const label = actionLabels[row.action] || row.action;
            const detailName = row.details?.name || row.details?.legal_name || row.details?.shop_name || row.details?.display_name || row.details?.email || '';
            const actorBase = row.actor_name || 'Owner';
            const actorText = row.actor_role ? `${actorBase} (${roleLabel(row.actor_role)})` : actorBase;
            return `<div class="team-audit-row">
                <div class="team-audit-main">
                    <strong>${escapeHtml(label)}</strong>
                    ${detailName ? `<span class="team-audit-detail">· ${escapeHtml(detailName)}</span>` : ''}
                </div>
                <div class="team-audit-meta">
                    <span>${escapeHtml(actorText)}</span>
                    <span>${escapeHtml(formatDateTime(row.created_at))}</span>
                </div>
            </div>`;
        }).join('');
    }

    function formatActivityAmount(amount, currency, eventType) {
        const num = Number(amount);
        if (!Number.isFinite(num)) return '';
        const absVal = Math.abs(num);
        const cur = String(currency || panelState.currentShop?.currency || 'EUR').toUpperCase();
        let formatted;
        try {
            formatted = new Intl.NumberFormat(isRu() ? 'ru-RU' : 'en-GB', {
                style: 'currency',
                currency: cur,
                minimumFractionDigits: 2,
                maximumFractionDigits: 2,
            }).format(absVal);
        } catch (_) {
            formatted = `${absVal.toFixed(2)} ${cur}`;
        }
        if (eventType === 'partially_refunded' || eventType === 'refunded' || num < 0) {
            return `−${formatted}`;
        }
        return formatted;
    }

    function renderCashierActivity() {
        if (!cashierActivityListEl) return;
        const rows = Array.isArray(state.staff_activity) ? state.staff_activity : [];
        if (rows.length === 0) {
            const emptyMsg = (typeof window.t === 'function' && window.t('team_activity_empty') !== 'team_activity_empty')
                ? window.t('team_activity_empty')
                : tr('Операций по чекам пока нет', 'No receipt activity yet');
            cashierActivityListEl.innerHTML = `<div class="team-empty-note">${escapeHtml(emptyMsg)}</div>`;
            return;
        }
        const eventLabels = isRu()
            ? {
                receipt_issued: 'Выдан чек',
                partially_refunded: 'Частичный возврат',
                refunded: 'Возврат чека',
                voided: 'Аннулирован чек',
            }
            : {
                receipt_issued: 'Receipt issued',
                partially_refunded: 'Partial refund',
                refunded: 'Receipt refunded',
                voided: 'Receipt voided',
            };

        const formatDayHeader = (iso) => {
            const d = new Date(iso);
            if (Number.isNaN(d.getTime())) return '';
            const now = new Date();
            const startOfDay = (dt) => new Date(dt.getFullYear(), dt.getMonth(), dt.getDate()).getTime();
            const diffDays = Math.round((startOfDay(now) - startOfDay(d)) / 86400000);
            if (diffDays === 0) return tr('Сегодня', 'Today');
            if (diffDays === 1) return tr('Вчера', 'Yesterday');
            try {
                return new Intl.DateTimeFormat(isRu() ? 'ru-RU' : 'en-GB', {
                    day: 'numeric',
                    month: 'short',
                    ...(d.getFullYear() !== now.getFullYear() ? { year: 'numeric' } : {}),
                }).format(d);
            } catch (_) {
                return d.toLocaleDateString();
            }
        };

        const formatTimeOnly = (iso) => {
            const d = new Date(iso);
            if (Number.isNaN(d.getTime())) return '';
            try {
                return new Intl.DateTimeFormat(isRu() ? 'ru-RU' : 'en-GB', {
                    hour: '2-digit',
                    minute: '2-digit',
                }).format(d);
            } catch (_) {
                return '';
            }
        };

        const groups = [];
        const groupMap = new Map();
        rows.forEach((row) => {
            const d = new Date(row.created_at);
            const dayKey = Number.isNaN(d.getTime())
                ? 'other'
                : `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
            if (!groupMap.has(dayKey)) {
                const entry = { label: formatDayHeader(row.created_at), items: [] };
                groupMap.set(dayKey, entry);
                groups.push(entry);
            }
            groupMap.get(dayKey).items.push(row);
        });

        cashierActivityListEl.innerHTML = groups.map((grp) => {
            const rowsHtml = grp.items.map((row) => {
                const baseLabel = eventLabels[row.event_type] || row.event_type;
                const refCode = row.location_receipt_code
                    ? row.location_receipt_code
                    : (row.receipt_number ? `#${row.receipt_number}` : '');
                const actionText = refCode ? `${baseLabel} ${refCode}` : baseLabel;
                const actorBase = row.actor_name || 'Owner';
                const timeText = formatTimeOnly(row.created_at);
                const metaParts = [];
                if (timeText) metaParts.push(timeText);
                metaParts.push(actorBase);
                if (row.location_name) metaParts.push(row.location_name);
                if (row.pos_serial) metaParts.push(row.pos_serial);
                const amountText = formatActivityAmount(row.amount, row.currency, row.event_type);
                const amountCls = row.event_type === 'voided'
                    ? ' is-void'
                    : (row.event_type === 'refunded' || row.event_type === 'partially_refunded' ? ' is-refund' : '');
                return `<div class="team-wallet-tx">
                    <div class="team-wallet-tx-main">
                        <div class="team-wallet-tx-title">${escapeHtml(actionText)}</div>
                        <div class="team-wallet-tx-sub">${escapeHtml(metaParts.join(' · '))}</div>
                    </div>
                    ${amountText ? `<div class="team-activity-amount${amountCls}">${escapeHtml(amountText)}</div>` : ''}
                </div>`;
            }).join('');

            return `<div class="team-activity-day-group">
                ${grp.label ? `<div class="team-activity-day-label">${escapeHtml(grp.label)}</div>` : ''}
                <div class="team-wallet-card">${rowsHtml}</div>
            </div>`;
        }).join('');
    }

    let loadedShopId = null;
    let loadTeamSeq = 0;

    function resetInviteFormState() {
        inviteForm?.reset();
        if (inviteEmailInput) inviteEmailInput.value = '';
        if (inviteNameInput) inviteNameInput.value = '';
        inviteRoleRadios.forEach((r) => { r.checked = r.value === 'cashier'; });
        if (inviteAllLocsCb) inviteAllLocsCb.checked = false;
        if (inviteLocsList) inviteLocsList.innerHTML = '';
        inviteLinkBox?.classList.add('is-hidden');
        if (inviteLinkInput) inviteLinkInput.value = '';
    }

    function resetForShopSwitch() {
        ++loadTeamSeq;
        loadedShopId = null;
        editingMemberId = null;
        resetLocationForm();
        resetInviteFormState();
        state = {
            role: panelState.currentRole || 'owner',
            locations: [],
            members: [],
            invites: [],
            audit_log: [],
            staff_activity: [],
        };
        if (membersListEl) membersListEl.innerHTML = '';
        if (invitesListEl) invitesListEl.innerHTML = '';
        if (locationsListEl) locationsListEl.innerHTML = '';
        if (auditListEl) auditListEl.innerHTML = '';
        if (cashierActivityListEl) cashierActivityListEl.innerHTML = '';
        locOrphanAlert?.classList.add('is-hidden');
    }

    async function loadTeamData() {
        const shopId = panelState.currentShop?.id;
        if (!shopId) return;
        const seq = ++loadTeamSeq;
        const isShopChange = String(loadedShopId || '') !== String(shopId);
        if (isShopChange) {
            editingMemberId = null;
            resetLocationForm();
            resetInviteFormState();
            state = {
                role: panelState.currentRole || 'owner',
                locations: [],
                members: [],
                invites: [],
                audit_log: [],
            staff_activity: [],
        };
            const loadingHtml = `<div class="team-empty-note">${escapeHtml(tr('Загрузка...', 'Loading...'))}</div>`;
            if (membersListEl) membersListEl.innerHTML = loadingHtml;
            if (invitesListEl) invitesListEl.innerHTML = '';
            if (locationsListEl) locationsListEl.innerHTML = loadingHtml;
            if (auditListEl) auditListEl.innerHTML = loadingHtml;
            if (cashierActivityListEl) cashierActivityListEl.innerHTML = loadingHtml;
            locOrphanAlert?.classList.add('is-hidden');
            if (inviteForm) inviteForm.inert = true;
            if (locForm) locForm.inert = true;
        }

        const [teamRes, activityRes] = await Promise.all([
            client.rpc('get_shop_team_and_locations', { p_shop_id: shopId }),
            client.rpc('get_shop_staff_activity', { p_shop_id: shopId, p_location_id: null, p_limit: 50 })
                .then((res) => res)
                .catch(() => ({ data: [], error: null })),
        ]);
        const { data, error } = teamRes;
        if (seq !== loadTeamSeq || String(panelState.currentShop?.id || '') !== String(shopId)) {
            return;
        }
        if (error) {
            const errMsg = translateRpcError(error);
            window.showToast(errMsg, 'error');
            if (isShopChange) {
                const retryHtml = `<div class="team-empty-note">
                    <p>${escapeHtml(errMsg)}</p>
                    <button type="button" class="btn btn-outline team-retry-load-btn">${escapeHtml(tr('Повторить', 'Retry'))}</button>
                </div>`;
                [membersListEl, locationsListEl, auditListEl, cashierActivityListEl].forEach((el) => {
                    if (!el) return;
                    el.innerHTML = retryHtml;
                    el.querySelector('.team-retry-load-btn')?.addEventListener('click', () => { void loadTeamData(); });
                });
            }
            return;
        }
        loadedShopId = String(shopId);
        if (inviteForm) inviteForm.inert = false;
        if (locForm) locForm.inert = false;
        state = {
            role: data?.role || panelState.currentRole || 'owner',
            locations: Array.isArray(data?.locations) ? data.locations : [],
            members: Array.isArray(data?.members) ? data.members : [],
            invites: Array.isArray(data?.invites) ? data.invites : [],
            audit_log: Array.isArray(data?.audit_log) ? data.audit_log : [],
            staff_activity: Array.isArray(activityRes?.data) ? activityRes.data : [],
        };
        setTab(activeTab, { instant: true });
        setAuditSubtab(activeAuditSubtab, { instant: true });
        syncInviteFormControls();
        renderInvites();
        renderMembers();
        renderLocations();
        renderCashierActivity();
        renderAuditLog();
        initialCollapseSynced = true;
    }

    toggleInviteBtn?.addEventListener('click', () => {
        if (inviteModal) {
            inviteLinkBox?.classList.add('is-hidden');
            setInviteFormOpen(true);
            setTimeout(() => inviteEmailInput?.focus({ preventScroll: true }), 80);
            return;
        }
        const willOpen = inviteCollapse?.classList.contains('is-collapsed');
        setInviteFormOpen(Boolean(willOpen));
        if (willOpen) setTimeout(() => inviteEmailInput?.focus({ preventScroll: true }), 80);
    });

    closeInviteModalBtn?.addEventListener('click', () => setInviteFormOpen(false));
    cancelInviteBtn?.addEventListener('click', () => setInviteFormOpen(false));
    inviteModal?.addEventListener('click', (e) => {
        if (e.target === inviteModal || e.target.classList.contains('modal-backdrop')) setInviteFormOpen(false);
    });

    toggleLocBtn?.addEventListener('click', () => {
        if (locModal) {
            resetLocationForm();
            setLocFormOpen(true, { isEdit: false });
            setTimeout(() => locNameInput?.focus({ preventScroll: true }), 80);
            return;
        }
        const willOpen = locCollapse?.classList.contains('is-collapsed');
        if (willOpen) resetLocationForm();
        setLocFormOpen(Boolean(willOpen));
        if (willOpen) setTimeout(() => locNameInput?.focus({ preventScroll: true }), 80);
    });

    closeLocModalBtn?.addEventListener('click', () => {
        resetLocationForm();
        setLocFormOpen(false);
    });
    locModal?.addEventListener('click', (e) => {
        if (e.target === locModal || e.target.classList.contains('modal-backdrop')) {
            resetLocationForm();
            setLocFormOpen(false);
        }
    });

    inviteRoleRadios.forEach((r) => r.addEventListener('change', syncInviteFormControls));
    inviteAllLocsCb?.addEventListener('change', syncInviteFormControls);

    inviteEmailPasteBtn?.addEventListener('click', async () => {
        if (!inviteEmailInput) return;
        try {
            if (!navigator.clipboard || typeof navigator.clipboard.readText !== 'function') {
                throw new Error('clipboard_unavailable');
            }
            const raw = (await navigator.clipboard.readText() || '').trim();
            if (!raw) {
                window.showToast(tr('Буфер обмена пуст', 'Clipboard is empty'), 'info');
                return;
            }
            const emailMatch = raw.match(/[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]{2,}/);
            inviteEmailInput.value = (emailMatch ? emailMatch[0] : raw).trim();
            syncInviteSubmitState();
            inviteEmailInput.focus();
            inviteEmailPasteBtn.classList.add('is-pasted');
            setTimeout(() => inviteEmailPasteBtn.classList.remove('is-pasted'), 1200);
        } catch (_) {
            inviteEmailInput.focus();
            window.showToast(tr('Вставьте email вручную (Ctrl+V / ⌘V)', 'Paste email manually (Ctrl+V / ⌘V)'), 'info');
        }
    });

    inviteLinkCopyBtn?.addEventListener('click', async () => {
        if (!inviteLinkInput?.value) return;
        try {
            await navigator.clipboard.writeText(inviteLinkInput.value);
            window.showToast(tr('Ссылка скопирована', 'Invite link copied'), 'success');
        } catch (_) {
            inviteLinkInput.select();
        }
    });

    function validateInviteForm() {
        const email = String(inviteEmailInput?.value || '').trim().toLowerCase();
        const displayName = String(inviteNameInput?.value || '').trim();
        const role = getSelectedInviteRole();
        const allLocs = Boolean(state.role === 'owner' && role === 'manager' && inviteAllLocsCb?.checked);
        const locationIds = allLocs
            ? []
            : Array.from(inviteLocsList?.querySelectorAll('input[type="checkbox"]:checked') || []).map((el) => el.value);

        if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) {
            window.showToast(tr('Введите корректный email', 'Enter a valid email address'), 'warning');
            focusFieldQuietly(inviteEmailInput);
            return null;
        }
        if (!displayName) {
            window.showToast(tr('Укажите имя сотрудника', 'Enter employee display name'), 'warning');
            focusFieldQuietly(inviteNameInput);
            return null;
        }
        if (!allLocs && locationIds.length === 0) {
            window.showToast(tr('Выберите хотя бы одну точку', 'Select at least one location'), 'warning');
            return null;
        }
        return { email, displayName, role, allLocs, locationIds };
    }

    let inviteHoldApproved = false;
    if (inviteSubmitBtn && inviteForm) {
        attachHoldToConfirm(inviteSubmitBtn, {
            duration: 1200,
            labelEl: inviteSubmitLabel,
            getHintText: () => tr('Удерживайте 1.2с', 'Hold 1.2s'),
            canStart: () => {
                if (!panelState.currentShop?.id || inviteSubmitBtn.disabled) return false;
                return Boolean(validateInviteForm());
            },
            onConfirm: () => {
                inviteHoldApproved = true;
                inviteForm.requestSubmit();
            },
        });
    }

    inviteForm?.addEventListener('input', syncInviteSubmitState);
    inviteForm?.addEventListener('change', syncInviteSubmitState);

    inviteForm?.addEventListener('submit', async (e) => {
        e.preventDefault();
        if (!inviteHoldApproved) return;
        inviteHoldApproved = false;
        const shopId = panelState.currentShop?.id;
        if (!shopId || !inviteSubmitBtn || inviteSubmitBtn.disabled) return;
        const validated = validateInviteForm();
        if (!validated) return;
        const { email, displayName, role, allLocs, locationIds } = validated;

        inviteSubmitBtn.disabled = true;
        try {
            const { error } = await client.rpc('create_shop_invite', {
                p_shop_id: shopId,
                p_role: role,
                p_display_name: displayName,
                p_location_ids: locationIds,
                p_all_locations: allLocs,
                p_email: email,
                p_expires_days: 7,
            });
            if (error) throw error;
            const link = buildInviteUrl(email);
            if (inviteLinkInput && inviteLinkBox) {
                inviteLinkInput.value = link;
                inviteLinkBox.classList.remove('is-hidden');
            }
            if (inviteEmailInput) inviteEmailInput.value = '';
            if (inviteNameInput) inviteNameInput.value = '';
            window.showToast(tr('Приглашение создано! Отправьте ссылку сотруднику.', 'Invite created! Share the link with your employee.'), 'success');
            await loadTeamData();
        } catch (err) {
            window.showToast(translateRpcError(err), 'error');
        } finally {
            syncInviteSubmitState();
        }
    });

    locCancelEditBtn?.addEventListener('click', () => {
        resetLocationForm();
        setLocFormOpen(false);
    });

    locForm?.addEventListener('submit', async (e) => {
        e.preventDefault();
        const shopId = panelState.currentShop?.id;
        if (!shopId || !locSubmitBtn || locSubmitBtn.disabled) return;
        const editId = String(locIdInput?.value || '').trim();
        const name = String(locNameInput?.value || '').trim();
        const address = String(locAddrInput?.value || '').trim();
        const phoneMode = getSelectedLocMode(locPhoneModeGroup);
        const emailMode = getSelectedLocMode(locEmailModeGroup);
        const rawPhone = String(locPhoneInput?.value || '').trim();
        const phone = phoneMode === 'custom' && rawPhone ? (normalizePhone(locPhoneCountry?.value, rawPhone) || rawPhone) : null;
        const email = emailMode === 'custom' ? (String(locEmailInput?.value || '').trim().toLowerCase() || null) : null;
        const prefix = String(locPrefixInput?.value || '').trim().toUpperCase() || null;
        const tz = String(locTzInput?.value || '').trim() || null;
        const setDefault = Boolean(locSetDefaultCb?.checked && !locDefaultWrap?.classList.contains('is-hidden'));

        if (!name) {
            window.showToast(tr('Укажите название точки', 'Enter location name'), 'warning');
            focusFieldQuietly(locNameInput);
            return;
        }
        if (!address) {
            window.showToast(tr('Укажите адрес точки', 'Enter location address'), 'warning');
            focusFieldQuietly(locAddrInput);
            return;
        }
        if (phoneMode === 'custom' && !phone) {
            window.showToast(tr('Укажите телефон точки или выберите «Бизнес»', 'Enter a custom phone or select Business'), 'warning');
            focusFieldQuietly(locPhoneInput);
            return;
        }
        if (emailMode === 'custom' && (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))) {
            window.showToast(tr('Укажите корректный email точки или выберите «Бизнес»', 'Enter a valid custom email or select Business'), 'warning');
            focusFieldQuietly(locEmailInput);
            return;
        }
        locSubmitBtn.disabled = true;
        try {
            if (editId) {
                const preserveHiddenPhone = editingLocOriginalPhoneMode === 'hidden' && !locPhoneModeTouched;
                const preserveHiddenEmail = editingLocOriginalEmailMode === 'hidden' && !locEmailModeTouched;
                const locPatch = {
                    name,
                    address,
                    ...(locPrefixInput?.disabled ? {} : { receipt_prefix: prefix }),
                    timezone: tz,
                    ...(preserveHiddenPhone ? {} : { phone_mode: phoneMode, contact_phone: phone }),
                    ...(preserveHiddenEmail ? {} : { email_mode: emailMode, contact_email: email }),
                    ...(setDefault ? { set_default: true } : {}),
                };
                const { data: patched, error } = await client.rpc('patch_shop_location', {
                    p_location_id: editId,
                    p_patch: locPatch,
                });
                if (error) throw error;
                window.showToast(tr('Точка обновлена', 'Location updated'), 'success');
                if (patched?.registered_address_matched_previous) {
                    locLegalAddrPrompt?.classList.remove('is-hidden');
                }
            } else {
                const { error } = await client.rpc('create_shop_location', {
                    p_shop_id: shopId,
                    p_name: name,
                    p_address: address,
                    p_contact_phone: phone,
                    p_contact_email: email,
                    p_receipt_prefix: prefix,
                    p_phone_mode: phoneMode,
                    p_email_mode: emailMode,
                    p_timezone: tz,
                });
                if (error) throw error;
                window.showToast(tr('Точка добавлена', 'Location created'), 'success');
            }
            needsContextRefresh = true;
            resetLocationForm();
            setLocFormOpen(false);
            await loadTeamData();
        } catch (err) {
            if (String(err?.message || '').includes('PREFIX_BELONGS_TO_ARCHIVED_LOCATION') && locPrefixConflictEl) {
                let conflict = null;
                try { conflict = JSON.parse(err.details || 'null'); } catch (_) { }
                if (conflict?.id) {
                    const cName = conflict.name || 'Archived location';
                    const cPref = conflict.receipt_prefix || prefix || '';
                    const titleText = tr('Этот префикс принадлежит архивной точке', 'This prefix belongs to an archived location');
                    const bodyText = isRu()
                        ? `Точка «${cName}» ранее использовала префикс ${cPref}. Восстановите её, чтобы продолжить нумерацию чеков, или выберите другой префикс.`
                        : `${cName} previously used the prefix ${cPref}. Restore this location to continue its receipt numbering or choose another prefix.`;
                    const restoreBtnText = tr('Восстановить точку', 'Restore location');
                    const chooseBtnText = tr('Выбрать другой префикс', 'Choose another prefix');
                    locPrefixConflictEl.innerHTML = `
                        <div class="team-orphan-title">
                            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="flex-shrink:0"><rect x="2" y="4" width="20" height="5" rx="1.5"/><path d="M4 9v9a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9"/><path d="M10 13h4"/></svg>
                            ${escapeHtml(titleText)}
                        </div>
                        <p>${escapeHtml(bodyText)}</p>
                        <div class="team-prefix-conflict-actions">
                            <button type="button" class="btn btn-primary btn-sm team-conflict-restore-btn">${escapeHtml(restoreBtnText)}</button>
                            <button type="button" class="btn btn-outline btn-sm team-conflict-dismiss-btn">${escapeHtml(chooseBtnText)}</button>
                        </div>`;
                    locPrefixConflictEl.classList.remove('is-hidden');
                    locPrefixConflictEl.querySelector('.team-conflict-restore-btn')?.addEventListener('click', (ev) => {
                        void handleRestoreLocation(conflict.id, ev.currentTarget);
                    });
                    locPrefixConflictEl.querySelector('.team-conflict-dismiss-btn')?.addEventListener('click', () => {
                        locPrefixConflictEl.classList.add('is-hidden');
                        locPrefixInput?.focus?.();
                        locPrefixInput?.select?.();
                    });
                    return;
                }
            }
            window.showToast(translateRpcError(err), 'error');
        } finally {
            locSubmitBtn.disabled = false;
        }
    });

    tabBtns.forEach((btn) => {
        btn.addEventListener('click', () => setTab(btn.dataset.teamTab));
    });

    function close() {
        if (restoreLocModal && !restoreLocModal.classList.contains('is-hidden')) return;
        if (!modal || modal.classList.contains('is-hidden') || modal.classList.contains('closing')) return;
        const shouldRefresh = needsContextRefresh;
        needsContextRefresh = false;
        modal.classList.add('closing');
        setTimeout(() => {
            modal.classList.add('is-hidden');
            modal.classList.remove('closing');
            modal.setAttribute('aria-hidden', 'true');
            editingMemberId = null;
            syncBodyModalLock();
            if (shouldRefresh) {
                void refreshBusinessContext();
            }
        }, 200);
    }

    async function open(initialTab = 'staff') {
        if (!modal || !panelState.currentShop?.id) return;
        activeTab = initialTab;
        initialCollapseSynced = false;
        inviteLinkBox?.classList.add('is-hidden');
        locOrphanAlert?.classList.add('is-hidden');
        resetLocationForm();
        setInviteFormOpen(false);
        setLocFormOpen(false);
        modal.classList.remove('closing', 'is-hidden');
        modal.setAttribute('aria-hidden', 'false');
        document.documentElement.classList.add('modal-open');
        syncBodyModalLock();
        setTab(activeTab, { instant: true });
        await loadTeamData();
        requestAnimationFrame(() => updateTabIndicator(true));
    }

    if (modal) {
        attachModalA11y(modal, { mode: 'hidden', onClose: close });
    }
    if (inviteModal) {
        attachModalA11y(inviteModal, { mode: 'hidden', onClose: () => setInviteFormOpen(false) });
    }
    if (locModal) {
        attachModalA11y(locModal, { mode: 'hidden', onClose: () => { resetLocationForm(); setLocFormOpen(false); } });
    }
    if (memberModal) {
        attachModalA11y(memberModal, { mode: 'hidden', onClose: closeMemberModal });
    }
    if (restoreLocModal) {
        attachModalA11y(restoreLocModal, { mode: 'hidden', onClose: closeRestoreLocationModal });
    }
    window.addEventListener('resize', () => {
        if (modal && !modal.classList.contains('is-hidden')) updateTabIndicator(true);
    });
    window.addEventListener('business-lang-changed', () => {
        if (!modal || modal.classList.contains('is-hidden')) return;
        syncInviteFormControls();
        renderInvites();
        renderMembers();
        renderLocations();
        renderAuditLog();
        requestAnimationFrame(() => updateTabIndicator(true));
    });
    window.addEventListener('business-shop-updated', () => {
        if (!modal || modal.classList.contains('is-hidden')) return;
        void loadTeamData();
    });

    closeBtn?.addEventListener('click', close);
    backdrop?.addEventListener('click', close);

    async function openForRestore(locationId) {
        activeTab = 'locations';
        activeLocSubtab = 'archived';
        await open();
        setTab('locations', { instant: true });
        setLocSubtab('archived');
        if (locationId) {
            await handleRestoreLocation(locationId);
        }
    }

    return { open, openForRestore, close, reload: loadTeamData, resetForShopSwitch };
}
