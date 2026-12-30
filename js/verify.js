import { supabase, SUPABASE_URL } from './supabase-client.js?v=202612301924';
import { logError, copyTextToClipboard, executeTurnstileOnDemand, clearTurnstileOnDemand, preloadTurnstileScript } from './security.js?v=202612301924';
import { createSegmentedIndicator } from './segmented-indicator.js?v=202612301924';
import { morphCopyButton, haptic, attachWindowFileDrop } from './ui-effects.js?v=202612301924';
import { mountGoogleGsi } from './google-gsi.js?v=202612301924';
import { attachModalA11y } from './modal-a11y.js?v=202612301924';
import { resolveReceiptSellerDisplay } from './seller-display.js?v=202612301924';
import './telegram-miniapp.js?v=202612301924';

const verifyTabsWrap = document.querySelector('.verify-tabs');
const verifyTabIndicatorEl = document.getElementById('verify-tab-indicator');
const tabs = document.querySelectorAll('.verify-tab');
const panels = {
    scan: document.getElementById('scan-panel'),
    upload: document.getElementById('upload-panel'),
    code: document.getElementById('code-panel'),
};
const hashLoadingBlock = document.getElementById('hash-loading-block');
const hashLoadingLoader = document.getElementById('hash-loading-loader');
const resultBlock = document.getElementById('verify-result');
const resultBlockWrapper = document.getElementById('result-block');
const retryRequestBtn = document.getElementById('verify-retry-request-btn');
const retryBtn = document.getElementById('verify-retry-btn');
const ctaBtn = document.getElementById('verify-cta-btn');
const ctaIcon = document.getElementById('verify-cta-icon');
const ctaLabel = document.getElementById('verify-cta-label');
const flipStageEl = document.getElementById('verify-flip-stage');
const flipInnerEl = document.getElementById('verify-flip-inner');
const frontTopbarEl = document.getElementById('verify-front-topbar');
const flipToBackBtn = document.getElementById('verify-flip-to-back');
const flipToFrontBtn = document.getElementById('verify-flip-to-front');
const cryptoBackEl = document.getElementById('verify-crypto-back');
const cryptoVersionEl = document.getElementById('verify-crypto-version');
const cryptoPosRowEl = document.getElementById('verify-crypto-pos-row');
const cryptoPosEl = document.getElementById('verify-crypto-pos');
const cryptoScopeEl = document.getElementById('verify-crypto-scope');
const cryptoSigEl = document.getElementById('verify-crypto-sig');
const cryptoTimeEl = document.getElementById('verify-crypto-time');
const cryptoCopySigBtn = document.getElementById('verify-crypto-copy-sig');
const claimCardEl = document.getElementById('verify-claim-card');
const claimHeaderEl = claimCardEl?.querySelector('.verify-claim-header');
const claimActionsAuthedEl = document.getElementById('verify-claim-actions-authed');
const claimActionsGuestEl = document.getElementById('verify-claim-actions-guest');
const claimDoneEl = document.getElementById('verify-claim-done');
const claimBtn = document.getElementById('verify-claim-btn');
const claimBtnLabel = document.getElementById('verify-claim-btn-label');
const claimOpenModalBtn = document.getElementById('verify-claim-open-modal-btn');
const claimModalEl = document.getElementById('verify-claim-modal');
const claimModalCloseBtn = document.getElementById('verify-claim-modal-close');
const verifyGoogleGsiSlot = document.getElementById('verify-google-gsi-slot');
const verifyGoogleFallbackBtn = document.getElementById('verify-google-fallback-btn');
const vcmReceiptMiniEl = document.getElementById('vcm-receipt-mini');
const vcmMiniShopEl = document.getElementById('vcm-mini-shop');
const vcmMiniMetaEl = document.getElementById('vcm-mini-meta');
const vcmMiniTotalEl = document.getElementById('vcm-mini-total');
const vcmPanels = {
    authed: document.getElementById('vcm-panel-authed'),
    authedDone: document.getElementById('vcm-panel-authed-done'),
    guestInput: document.getElementById('vcm-panel-guest-input'),
    guestConfirm: document.getElementById('vcm-panel-guest-confirm'),
    guestDone: document.getElementById('vcm-panel-guest-done'),
};
const vcmAuthedEmailEl = document.getElementById('vcm-authed-email');
const vcmAuthedSaveBtn = document.getElementById('vcm-authed-save-btn');
const vcmAuthedSaveLabel = document.getElementById('vcm-authed-save-label');
const vcmJustViewAuthedBtn = document.getElementById('vcm-just-view-authed');
const vcmAuthedDashLink = document.getElementById('vcm-authed-dash-link');
const vcmAuthedDoneCloseBtn = document.getElementById('vcm-authed-done-close');
const vcmEmailForm = document.getElementById('vcm-email-form');
const vcmEmailInput = document.getElementById('vcm-email-input');
const vcmTypoSlot = document.getElementById('vcm-typo-slot');
const vcmJustViewGuestBtn = document.getElementById('vcm-just-view-guest');
const vcmConfirmEmailDisplay = document.getElementById('vcm-confirm-email-display');
const vcmConfirmSendBtn = document.getElementById('vcm-confirm-send-btn');
const vcmConfirmSendLabel = document.getElementById('vcm-confirm-send-label');
const vcmConfirmEditBtn = document.getElementById('vcm-confirm-edit-btn');
const vcmDoneEmailEl = document.getElementById('vcm-done-email');
const vcmDoneRegisterBtn = document.getElementById('vcm-done-register-btn');
const vcmDoneLoginBtn = document.getElementById('vcm-done-login-btn');
const vcmCorrectEmailBtn = document.getElementById('vcm-correct-email-btn');
const vcmGuestDoneCloseBtn = document.getElementById('vcm-guest-done-close');
const alreadyClaimedNoteEl = document.getElementById('verify-already-claimed-note');
let verifyGsiMounted = false;
let emailClaimSending = false;
let pendingGuestEmail = '';
let activeCorrectionToken = '';
let correctionMode = false;
let correctionExpiryTimer = null;
let autoOpenedClaimScope = '';
let autoOpenClaimTimer = null;
const VERIFY_SESSION_CLAIM_KEY = 'valuon-verify-claim-token';
const VERIFY_SESSION_SHORT_KEY = 'valuon-verify-last-short';
let lastVerifiedSig = '';
let lastVerifiedShortCode = '';
let pendingRetryTarget = null;
let pendingRetryFile = null;
let pendingClaimToken = '';
let pendingAutoClaim = false;
let pendingOpenDashAfterClaim = false;
let lastClaimable = false;
let lastAlreadyClaimed = false;
let lastIsOwner = false;
let lastIsShopOwner = false;
let lastOwnerReceiptId = '';
let lastOwnerReceiptNum = '';
let justClaimed = false;
let claimingNow = false;
let isUserSignedIn = false;
let currentAccessToken = '';
let currentUserEmail = '';
let isCardFlipped = false;
let flipHeightCleanupTimer = null;
let flipFrontCollapseTimer = null;

function syncFlipHeight() {
    if (!flipInnerEl || !isCardFlipped || !cryptoBackEl) return;
    const h = cryptoBackEl.offsetHeight;
    if (h > 0) flipInnerEl.style.height = `${h}px`;
}

if (typeof ResizeObserver === 'function' && cryptoBackEl) {
    const backResizeObserver = new ResizeObserver(() => {
        if (isCardFlipped) syncFlipHeight();
    });
    backResizeObserver.observe(cryptoBackEl);
}

function setVerifyCardFlipped(flipped, { instant = false } = {}) {
    if (!flipStageEl || !flipInnerEl || !resultBlock || !cryptoBackEl) return;
    const next = Boolean(flipped);
    if (flipHeightCleanupTimer) {
        clearTimeout(flipHeightCleanupTimer);
        flipHeightCleanupTimer = null;
    }
    if (flipFrontCollapseTimer) {
        clearTimeout(flipFrontCollapseTimer);
        flipFrontCollapseTimer = null;
    }

    if (instant) {
        isCardFlipped = next;
        flipStageEl.classList.toggle('is-flipped', next);
        resultBlock.classList.toggle('is-front-collapsed', next);
        resultBlock.setAttribute('aria-hidden', String(next));
        cryptoBackEl.setAttribute('aria-hidden', String(!next));
        flipToBackBtn?.setAttribute('aria-expanded', String(next));
        if (next) {
            syncFlipHeight();
        } else {
            flipInnerEl.style.height = '';
        }
        return;
    }

    const reducedMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

    if (next) {
        isCardFlipped = true;
        resultBlock.classList.remove('is-front-collapsed');
        const frontH = resultBlock.offsetHeight;
        const backH = cryptoBackEl.offsetHeight;
        if (frontH > 0) flipInnerEl.style.height = `${frontH}px`;
        void flipInnerEl.offsetHeight;
        flipStageEl.classList.add('is-flipped');
        if (backH > 0) flipInnerEl.style.height = `${backH}px`;
        resultBlock.setAttribute('aria-hidden', 'true');
        cryptoBackEl.setAttribute('aria-hidden', 'false');
        flipToBackBtn?.setAttribute('aria-expanded', 'true');
        haptic([12]);
        if (document.activeElement && resultBlock.contains(document.activeElement)) {
            try { flipToFrontBtn?.focus({ preventScroll: true }); } catch (_) { /* ignore */ }
        }
        flipFrontCollapseTimer = setTimeout(() => {
            flipFrontCollapseTimer = null;
            if (isCardFlipped) {
                resultBlock.classList.add('is-front-collapsed');
                syncFlipHeight();
            }
        }, reducedMotion ? 160 : 250);
        if (flipStageEl.getBoundingClientRect().top < 0) {
            flipStageEl.scrollIntoView({ behavior: reducedMotion ? 'auto' : 'smooth', block: 'nearest' });
        }
    } else {
        isCardFlipped = false;
        const curH = cryptoBackEl.offsetHeight;
        resultBlock.classList.remove('is-front-collapsed');
        const frontH = resultBlock.offsetHeight;
        if (curH > 0) flipInnerEl.style.height = `${curH}px`;
        void flipInnerEl.offsetHeight;
        flipStageEl.classList.remove('is-flipped');
        if (frontH > 0) flipInnerEl.style.height = `${frontH}px`;
        resultBlock.setAttribute('aria-hidden', 'false');
        cryptoBackEl.setAttribute('aria-hidden', 'true');
        flipToBackBtn?.setAttribute('aria-expanded', 'false');
        haptic([10]);
        if (document.activeElement && cryptoBackEl.contains(document.activeElement)) {
            try { flipToBackBtn?.focus({ preventScroll: true }); } catch (_) { /* ignore */ }
        }
        flipHeightCleanupTimer = setTimeout(() => {
            flipHeightCleanupTimer = null;
            if (!isCardFlipped && flipInnerEl) flipInnerEl.style.height = '';
        }, reducedMotion ? 220 : 460);
    }
}

flipToBackBtn?.addEventListener('click', () => setVerifyCardFlipped(true));
flipToFrontBtn?.addEventListener('click', () => setVerifyCardFlipped(false));
document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && isCardFlipped && !claimModalEl?.classList.contains('is-open')) {
        setVerifyCardFlipped(false);
    }
});

function formatShortSig(sig) {
    const s = String(sig || '').trim();
    if (s.length <= 24) return s || '—';
    return `${s.slice(0, 14)}…${s.slice(-8)}`;
}

cryptoCopySigBtn?.addEventListener('click', async () => {
    if (!lastVerifiedSig) return;
    try {
        await copyTextToClipboard(lastVerifiedSig);
        morphCopyButton(cryptoCopySigBtn, 1600);
        window.showToast?.(window.t('crypto_sig_copied') || 'Signature copied', 'success');
    } catch (_) { /* ignore clipboard failure */ }
});

const refreshAuthState = async () => {
    try {
        const { data: { session } } = await supabase.auth.getSession();
        isUserSignedIn = Boolean(session);
        currentAccessToken = session?.access_token || '';
        currentUserEmail = session?.user?.email || '';
    } catch (_) {
        isUserSignedIn = false;
        currentAccessToken = '';
        currentUserEmail = '';
    }
    return isUserSignedIn;
};

const EMAIL_TYPO_DOMAINS = {
    'gmial.com': 'gmail.com',
    'gmal.com': 'gmail.com',
    'gamil.com': 'gmail.com',
    'gmail.co': 'gmail.com',
    'gnail.com': 'gmail.com',
    'icoud.com': 'icloud.com',
    'iclod.com': 'icloud.com',
    'yandx.ru': 'yandex.ru',
    'yadnex.ru': 'yandex.ru',
    'mail.r': 'mail.ru',
    'hotmial.com': 'hotmail.com',
    'outlok.com': 'outlook.com',
    'yaho.com': 'yahoo.com',
};

function suggestEmailTypo(raw) {
    const parts = String(raw || '').trim().toLowerCase().split('@');
    if (parts.length !== 2 || !parts[0]) return null;
    const fixed = EMAIL_TYPO_DOMAINS[parts[1]];
    return fixed ? `${parts[0]}@${fixed}` : null;
}

function renderTypoChip(rawEmail) {
    if (!vcmTypoSlot) return;
    const suggestion = suggestEmailTypo(rawEmail);
    if (!suggestion) {
        vcmTypoSlot.innerHTML = '';
        return;
    }
    const tpl = window.t('claim_typo_suggest') || 'Did you mean {email}?';
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'vcm-typo-chip';
    btn.textContent = tpl.replace('{email}', suggestion);
    btn.addEventListener('click', () => {
        if (vcmEmailInput) vcmEmailInput.value = suggestion;
        pendingGuestEmail = suggestion;
        vcmTypoSlot.innerHTML = '';
    });
    vcmTypoSlot.innerHTML = '';
    vcmTypoSlot.appendChild(btn);
}

function populateVcmReceiptMini() {
    if (!vcmReceiptMiniEl || !lastResultData) return;
    const shop = lastResultData.store || lastResultData.shopName || '—';
    const num = lastResultData.receiptNumber || '';
    const date = lastResultData.date || '';
    const meta = [num, date].filter(Boolean).join(' · ');
    if (vcmMiniShopEl) vcmMiniShopEl.textContent = shop;
    if (vcmMiniMetaEl) vcmMiniMetaEl.textContent = meta || '—';
    if (vcmMiniTotalEl) vcmMiniTotalEl.textContent = lastResultData.amount || '—';
    vcmReceiptMiniEl.style.display = '';
}

const VCM_PANEL_ORDER = { authed: 0, authedDone: 1, guestInput: 0, guestConfirm: 1, guestDone: 2 };
let activeVcmPanelName = null;
let vcmHeightTimer = null;

function showVcmPanel(name, { animate = true, direction = null } = {}) {
    const modalBox = claimModalEl?.querySelector('.verify-claim-modal');
    const isModalVisible = Boolean(claimModalEl?.classList.contains('is-open'));
    const shouldAnimate = animate && isModalVisible && activeVcmPanelName && activeVcmPanelName !== name;
    const resolvedDir = direction || (
        (VCM_PANEL_ORDER[name] ?? 0) < (VCM_PANEL_ORDER[activeVcmPanelName] ?? 0) ? 'back' : 'forward'
    );

    let startHeight = 0;
    if (shouldAnimate && modalBox) {
        if (vcmHeightTimer) {
            clearTimeout(vcmHeightTimer);
            vcmHeightTimer = null;
        }
        startHeight = modalBox.getBoundingClientRect().height;
        modalBox.style.height = `${startHeight}px`;
    }

    Object.entries(vcmPanels).forEach(([k, el]) => {
        if (!el) return;
        el.classList.remove('vcm-anim-forward', 'vcm-anim-back');
        if (k === name) {
            el.style.display = '';
            if (shouldAnimate) {
                void el.offsetWidth;
                el.classList.add(resolvedDir === 'back' ? 'vcm-anim-back' : 'vcm-anim-forward');
            }
        } else {
            el.style.display = 'none';
        }
    });

    if (vcmReceiptMiniEl) {
        vcmReceiptMiniEl.style.display = (name === 'authed' || name === 'guestInput') && lastResultData ? '' : 'none';
    }

    activeVcmPanelName = name;

    if (shouldAnimate && modalBox && startHeight > 0) {
        modalBox.style.height = 'auto';
        const endHeight = modalBox.getBoundingClientRect().height;
        modalBox.style.height = `${startHeight}px`;
        void modalBox.offsetHeight;
        modalBox.style.height = `${endHeight}px`;
        vcmHeightTimer = setTimeout(() => {
            modalBox.style.height = '';
            vcmHeightTimer = null;
        }, 300);
    }
}

function clearCorrectionState() {
    activeCorrectionToken = '';
    correctionMode = false;
    if (correctionExpiryTimer) {
        clearTimeout(correctionExpiryTimer);
        correctionExpiryTimer = null;
    }
    if (vcmCorrectEmailBtn) vcmCorrectEmailBtn.style.display = 'none';
}

function clearPendingMagicEmail() {
    clearCorrectionState();
    pendingGuestEmail = '';
}

function restorePendingMagicEmail() { /* no-op */ }

function resetClaimState({ clearStorage = false } = {}) {
    lastClaimable = false;
    lastAlreadyClaimed = false;
    lastIsOwner = false;
    lastIsShopOwner = false;
    lastOwnerReceiptId = '';
    lastOwnerReceiptNum = '';
    const shopOwnerBar = document.getElementById('verify-shop-owner-bar');
    if (shopOwnerBar) shopOwnerBar.style.display = 'none';
    justClaimed = false;
    claimingNow = false;
    if (clearStorage) {
        pendingClaimToken = '';
        pendingAutoClaim = false;
        try { sessionStorage.removeItem(VERIFY_SESSION_CLAIM_KEY); } catch (_) { /* ignore */ }
        clearPendingMagicEmail();
    } else {
        clearCorrectionState();
        showVcmPanel(isUserSignedIn ? 'authed' : 'guestInput');
    }
    if (claimCardEl) {
        claimCardEl.style.display = 'none';
        claimCardEl.classList.remove('is-claimed');
    }
    if (claimHeaderEl) claimHeaderEl.style.display = '';
    if (claimActionsAuthedEl) claimActionsAuthedEl.style.display = 'none';
    if (claimActionsGuestEl) claimActionsGuestEl.style.display = 'none';
    if (claimDoneEl) claimDoneEl.style.display = 'none';
    if (alreadyClaimedNoteEl) alreadyClaimedNoteEl.style.display = 'none';
}

function buildClaimRedirectParam({ openDash = false } = {}) {
    if (!pendingClaimToken) return '/dashboard#view-receipts';
    const tail = openDash ? '&autoclaim=1&open_dash=1' : '&autoclaim=1';
    if (lastVerifiedShortCode) {
        return `/verify?r=${encodeURIComponent(lastVerifiedShortCode)}&c=${encodeURIComponent(pendingClaimToken)}${tail}`;
    }
    if (!lastVerifiedSig) return '/dashboard#view-receipts';
    return `/verify?sig=${encodeURIComponent(lastVerifiedSig)}&c=${encodeURIComponent(pendingClaimToken)}${tail}`;
}

async function performWalkinClaim() {
    if (claimingNow || !pendingClaimToken || !isUserSignedIn) return;
    claimingNow = true;
    pendingAutoClaim = false;
    if (claimBtn) claimBtn.disabled = true;
    if (claimBtnLabel) {
        claimBtnLabel.textContent = window.t('claim_btn_loading') || 'Saving…';
    }
    if (vcmAuthedSaveBtn) vcmAuthedSaveBtn.disabled = true;
    if (vcmAuthedSaveLabel) {
        vcmAuthedSaveLabel.textContent = window.t('claim_btn_loading') || 'Saving…';
    }
    try {
        const { data, error } = await supabase.rpc('claim_walkin_receipt', {
            p_claim_token: pendingClaimToken
        });
        if (error) {
            throw error;
        }
        if (data?.ok) {
            justClaimed = true;
            lastIsOwner = true;
            lastClaimable = false;
            lastAlreadyClaimed = false;
            pendingClaimToken = '';
            const shouldOpenDash = pendingOpenDashAfterClaim;
            pendingOpenDashAfterClaim = false;
            try { sessionStorage.removeItem(VERIFY_SESSION_CLAIM_KEY); } catch (_) { /* ignore */ }
            if (lastResultState?.raw?.receipt) {
                lastResultState.raw.receipt.status = 'verified';
                lastResultState.raw.isOwner = true;
            }
            const verifiedLabel = window.t('seller_verified');
            if (lastResultData) {
                lastResultData.sellerStatus = verifiedLabel;
            }
            if (resultSellerStatus) {
                resultSellerStatus.textContent = verifiedLabel;
            }
            if (lastResultData && lastResultState?.raw) {
                renderVerifyTimeline(lastResultData, lastResultState.raw);
            }
            const claimedId = data.receipt_id ? String(data.receipt_id) : '';
            const dashUrl = claimedId
                ? `/dashboard?highlight=${encodeURIComponent(claimedId)}#view-receipts`
                : '/dashboard#view-receipts';
            const doneDashLink = claimDoneEl?.querySelector('a[href*="/dashboard"]');
            if (doneDashLink) doneDashLink.href = dashUrl;
            if (vcmAuthedDashLink) vcmAuthedDashLink.href = dashUrl;
            if (claimModalEl?.classList.contains('is-open')) {
                showVcmPanel('authedDone');
            }
            haptic([12, 35, 18]);
            window.showToast?.(window.t('claim_success_toast') || 'Receipt saved to your Valuon!', 'success');
            updateVerifyCta(true);
            if (shouldOpenDash) {
                setTimeout(() => { window.location.href = dashUrl; }, 450);
            }
            return;
        }
        const errCode = data?.error || 'unknown';
        if (errCode === 'already_claimed') {
            lastClaimable = false;
            lastAlreadyClaimed = true;
            pendingClaimToken = '';
            try { sessionStorage.removeItem(VERIFY_SESSION_CLAIM_KEY); } catch (_) { /* ignore */ }
            window.showToast?.(window.t('claim_err_already_claimed') || 'This receipt has already been claimed', 'warning');
            updateVerifyCta(true);
        } else if (errCode === 'expired') {
            lastClaimable = false;
            pendingClaimToken = '';
            try { sessionStorage.removeItem(VERIFY_SESSION_CLAIM_KEY); } catch (_) { /* ignore */ }
            window.showToast?.(window.t('claim_err_expired') || 'The 7-day claim window for this QR code has expired', 'warning');
            updateVerifyCta(true);
        } else if (errCode === 'receipt_closed') {
            lastClaimable = false;
            window.showToast?.(window.t('claim_err_closed') || 'This receipt was refunded or voided and cannot be claimed', 'warning');
            updateVerifyCta(true);
        } else {
            window.showToast?.(window.t('claim_err_generic') || 'Could not save receipt. Please try again.', 'error');
        }
    } catch (err) {
        logError('verify:claimWalkin', err);
        window.showToast?.(window.t('claim_err_generic') || 'Could not save receipt. Please try again.', 'error');
    } finally {
        claimingNow = false;
        if (claimBtn) claimBtn.disabled = false;
        if (claimBtnLabel) {
            claimBtnLabel.textContent = window.t('claim_btn') || 'Claim to my Valuon';
        }
        if (vcmAuthedSaveBtn) vcmAuthedSaveBtn.disabled = false;
        if (vcmAuthedSaveLabel) {
            vcmAuthedSaveLabel.textContent = window.t('claim_btn') || 'Save to my Valuon';
        }
    }
}

claimBtn?.addEventListener('click', () => {
    openVerifyClaimModal();
});

vcmAuthedSaveBtn?.addEventListener('click', () => {
    performWalkinClaim();
});

function openVerifyClaimModal(initialPanel = null) {
    if (!claimModalEl) return;
    populateVcmReceiptMini();
    if (initialPanel) {
        showVcmPanel(initialPanel, { animate: false });
    } else if (isUserSignedIn) {
        if (vcmAuthedEmailEl) vcmAuthedEmailEl.textContent = currentUserEmail || 'Valuon';
        showVcmPanel(justClaimed ? 'authedDone' : 'authed', { animate: false });
    } else {
        correctionMode = false;
        showVcmPanel('guestInput', { animate: false });
    }
    claimModalEl.classList.add('is-open');
    claimModalEl.setAttribute('aria-hidden', 'false');
    document.documentElement.classList.add('verify-modal-open');
    if (!isUserSignedIn) {
        requestAnimationFrame(() => {
            ensureVerifyGoogleGsiMounted();
        });
    }
}

function closeVerifyClaimModal() {
    if (!claimModalEl) return;
    claimModalEl.classList.remove('is-open');
    claimModalEl.setAttribute('aria-hidden', 'true');
    document.documentElement.classList.remove('verify-modal-open');
}

vcmJustViewAuthedBtn?.addEventListener('click', closeVerifyClaimModal);
vcmAuthedDoneCloseBtn?.addEventListener('click', closeVerifyClaimModal);
vcmJustViewGuestBtn?.addEventListener('click', closeVerifyClaimModal);
vcmGuestDoneCloseBtn?.addEventListener('click', closeVerifyClaimModal);

claimOpenModalBtn?.addEventListener('click', () => {
    openVerifyClaimModal();
});

ctaBtn?.addEventListener('click', (e) => {
    if (!isUserSignedIn && claimModalEl) {
        e.preventDefault();
        openVerifyClaimModal();
    }
});

claimModalCloseBtn?.addEventListener('click', closeVerifyClaimModal);
claimModalEl?.addEventListener('click', (e) => {
    if (e.target === claimModalEl) closeVerifyClaimModal();
});
attachModalA11y(claimModalEl, {
    mode: 'is-open',
    contentSelector: '.verify-claim-modal',
    initialFocus: '#verify-claim-modal-close',
    swipeToDismiss: true,
    onClose: closeVerifyClaimModal,
});

async function ensureVerifyGoogleGsiMounted() {
    if (verifyGsiMounted || !verifyGoogleGsiSlot || !verifyGoogleFallbackBtn) return;
    verifyGsiMounted = true;
    const mounted = await mountGoogleGsi({
        slotEl: verifyGoogleGsiSlot,
        fallbackBtn: verifyGoogleFallbackBtn,
        supabase,
        getRedirectUrl: () => buildClaimRedirectParam(),
        onSuccess: async () => {
            closeVerifyClaimModal();
            await refreshAuthState();
            if (lastClaimable && pendingClaimToken) {
                pendingAutoClaim = true;
                updateVerifyCta(true);
                if (!claimingNow) {
                    await performWalkinClaim();
                }
            } else {
                window.location.href = '/dashboard#view-receipts';
            }
        },
        onError: (err) => {
            logError('verify:googleGsi', err);
            window.showToast?.(window.t('claim_google_err') || 'Google sign-in failed. Please try email link instead.', 'error');
        },
    });
    if (!mounted) {
        verifyGoogleGsiSlot.classList.add('hidden');
        verifyGoogleFallbackBtn.classList.remove('hidden');
    }
}

verifyGoogleFallbackBtn?.addEventListener('click', async () => {
    verifyGoogleFallbackBtn.disabled = true;
    try {
        const redirectTo = window.location.origin + buildClaimRedirectParam();
        const { error } = await supabase.auth.signInWithOAuth({
            provider: 'google',
            options: { redirectTo },
        });
        if (error) throw error;
    } catch (err) {
        logError('verify:googleOAuth', err);
        verifyGoogleFallbackBtn.disabled = false;
        window.showToast?.(window.t('claim_google_err') || 'Google sign-in failed. Please try email link instead.', 'error');
    }
});

vcmEmailInput?.addEventListener('input', () => {
    pendingGuestEmail = (vcmEmailInput.value || '').trim();
    renderTypoChip(pendingGuestEmail);
});

vcmEmailForm?.addEventListener('submit', (e) => {
    e.preventDefault();
    const email = (vcmEmailInput?.value || '').trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) {
        window.showToast?.(window.t('claim_magic_invalid_email') || 'Please enter a valid email address', 'warning');
        vcmEmailInput?.focus();
        return;
    }
    pendingGuestEmail = email;
    if (vcmConfirmEmailDisplay) vcmConfirmEmailDisplay.textContent = email;
    showVcmPanel('guestConfirm');
});

vcmConfirmEditBtn?.addEventListener('click', () => {
    showVcmPanel('guestInput');
    setTimeout(() => vcmEmailInput?.focus(), 60);
});

vcmCorrectEmailBtn?.addEventListener('click', () => {
    if (!activeCorrectionToken) return;
    correctionMode = true;
    if (vcmEmailInput) vcmEmailInput.value = '';
    if (vcmTypoSlot) vcmTypoSlot.innerHTML = '';
    showVcmPanel('guestInput');
    setTimeout(() => vcmEmailInput?.focus(), 60);
});

vcmConfirmSendBtn?.addEventListener('click', async () => {
    if (emailClaimSending || !pendingGuestEmail) return;
    const isCorrection = correctionMode && Boolean(activeCorrectionToken);
    if (!isCorrection && !pendingClaimToken) {
        window.showToast?.(window.t('claim_err_already_claimed') || 'This receipt has already been claimed', 'warning');
        closeVerifyClaimModal();
        return;
    }
    emailClaimSending = true;
    vcmConfirmSendBtn.disabled = true;
    if (vcmConfirmEditBtn) vcmConfirmEditBtn.disabled = true;
    if (vcmConfirmSendLabel) {
        vcmConfirmSendLabel.textContent = window.t('claim_magic_sending') || 'Sending…';
    }
    try {
        const curLang = (typeof window.getValuonLang === 'function' ? window.getValuonLang() : document.documentElement.lang) || 'en';
        const payload = isCorrection
            ? { correction_token: activeCorrectionToken, email: pendingGuestEmail, lang: curLang }
            : { claim_token: pendingClaimToken, email: pendingGuestEmail, lang: curLang };
        const resp = await fetch(`${SUPABASE_URL}/functions/v1/claim-receipt-by-email`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload),
        });
        const data = await resp.json().catch(() => ({}));
        if (!resp.ok || !data?.ok) {
            const errCode = data?.error || 'unknown';
            if (errCode === 'already_claimed' || errCode === 'invalid_or_claimed') {
                lastClaimable = false;
                lastAlreadyClaimed = true;
                pendingClaimToken = '';
                try { sessionStorage.removeItem(VERIFY_SESSION_CLAIM_KEY); } catch (_) { /* ignore */ }
                window.showToast?.(window.t('claim_err_already_claimed') || 'This receipt has already been claimed', 'warning');
                closeVerifyClaimModal();
                updateVerifyCta(true);
                return;
            }
            if (errCode === 'expired') {
                lastClaimable = false;
                pendingClaimToken = '';
                try { sessionStorage.removeItem(VERIFY_SESSION_CLAIM_KEY); } catch (_) { /* ignore */ }
                window.showToast?.(window.t('claim_err_expired') || 'The 7-day claim window for this QR code has expired', 'warning');
                closeVerifyClaimModal();
                updateVerifyCta(true);
                return;
            }
            if (errCode === 'rate_limited') {
                window.showToast?.(window.t('claim_magic_rate_limit') || 'Please wait a moment before trying again.', 'warning');
                return;
            }
            if (errCode === 'correction_expired' || errCode === 'correction_unavailable') {
                clearCorrectionState();
                window.showToast?.(window.t('claim_correction_expired') || 'Email change window has expired.', 'warning');
                showVcmPanel('guestDone');
                return;
            }
            throw new Error(errCode);
        }

        const finalEmail = String(data.email || pendingGuestEmail);
        lastClaimable = false;
        pendingClaimToken = '';
        try { sessionStorage.removeItem(VERIFY_SESSION_CLAIM_KEY); } catch (_) { /* ignore */ }

        if (vcmDoneEmailEl) vcmDoneEmailEl.textContent = finalEmail;
        const encodedEmail = encodeURIComponent(finalEmail);
        if (vcmDoneRegisterBtn) vcmDoneRegisterBtn.href = `/register?email=${encodedEmail}`;
        if (vcmDoneLoginBtn) vcmDoneLoginBtn.href = `/login?email=${encodedEmail}`;

        clearCorrectionState();
        if (!isCorrection && data.correction_token) {
            activeCorrectionToken = String(data.correction_token);
            if (vcmCorrectEmailBtn) vcmCorrectEmailBtn.style.display = '';
            correctionExpiryTimer = setTimeout(() => {
                clearCorrectionState();
            }, 115 * 1000);
        }

        showVcmPanel('guestDone');
        haptic([12, 35, 18]);
        updateVerifyCta(true);
    } catch (err) {
        logError('verify:claimByEmail', err);
        window.showToast?.(window.t('claim_err_generic') || 'Could not save receipt. Please try again.', 'error');
    } finally {
        emailClaimSending = false;
        vcmConfirmSendBtn.disabled = false;
        if (vcmConfirmEditBtn) vcmConfirmEditBtn.disabled = false;
        if (vcmConfirmSendLabel) {
            vcmConfirmSendLabel.textContent = window.t('claim_confirm_send_btn') || 'Yes, send here';
        }
    }
});

supabase.auth.onAuthStateChange(async (event, session) => {
    if ((event === 'SIGNED_IN' || event === 'TOKEN_REFRESHED') && session?.access_token) {
        isUserSignedIn = true;
        currentAccessToken = session.access_token;
        currentUserEmail = session?.user?.email || '';
        clearPendingMagicEmail();
        closeVerifyClaimModal();
        // Strip leftover #access_token=... hash once Supabase has consumed it
        if (/#(?:[^&]*&)?access_token=/i.test(window.location.hash || '')) {
            try {
                window.history.replaceState(null, '', window.location.pathname + window.location.search);
            } catch (_) { /* ignore */ }
        }
        if (lastResultData) {
            updateVerifyCta(true);
            if (lastClaimable && pendingClaimToken && pendingAutoClaim && !claimingNow) {
                await performWalkinClaim();
            }
        }
    } else if (event === 'SIGNED_OUT') {
        isUserSignedIn = false;
        currentAccessToken = '';
        currentUserEmail = '';
        if (lastResultData) updateVerifyCta(true);
    }
});

function updateClaimCard(visible) {
    if (!claimCardEl || !alreadyClaimedNoteEl) return false;
    const isDemo = Boolean(activeDemoMode || lastResultData?.isDemo);
    if (!visible || isDemo) {
        claimCardEl.style.display = 'none';
        alreadyClaimedNoteEl.style.display = 'none';
        return false;
    }
    if (justClaimed) {
        claimCardEl.style.display = '';
        claimCardEl.classList.add('is-claimed');
        if (claimHeaderEl) claimHeaderEl.style.display = 'none';
        if (claimActionsAuthedEl) claimActionsAuthedEl.style.display = 'none';
        if (claimActionsGuestEl) claimActionsGuestEl.style.display = 'none';
        if (claimDoneEl) claimDoneEl.style.display = '';
        alreadyClaimedNoteEl.style.display = 'none';
        return true;
    }
    if (lastClaimable && pendingClaimToken) {
        claimCardEl.style.display = '';
        claimCardEl.classList.remove('is-claimed');
        if (claimHeaderEl) claimHeaderEl.style.display = '';
        if (claimDoneEl) claimDoneEl.style.display = 'none';
        alreadyClaimedNoteEl.style.display = 'none';
        if (isUserSignedIn) {
            if (claimActionsAuthedEl) claimActionsAuthedEl.style.display = '';
            if (claimActionsGuestEl) claimActionsGuestEl.style.display = 'none';
            if (pendingAutoClaim && !claimingNow) {
                performWalkinClaim();
            }
        } else {
            if (claimActionsAuthedEl) claimActionsAuthedEl.style.display = 'none';
            if (claimActionsGuestEl) claimActionsGuestEl.style.display = '';
        }
        const claimScope = `${lastVerifiedShortCode || lastVerifiedSig}:${pendingClaimToken}`;
        if (!pendingAutoClaim && autoOpenedClaimScope !== claimScope) {
            autoOpenedClaimScope = claimScope;
            if (autoOpenClaimTimer) clearTimeout(autoOpenClaimTimer);
            autoOpenClaimTimer = setTimeout(() => {
                autoOpenClaimTimer = null;
                if (lastClaimable && pendingClaimToken && !justClaimed && !claimModalEl?.classList.contains('is-open')) {
                    openVerifyClaimModal();
                }
            }, 450);
        }
        return true;
    }
    claimCardEl.style.display = 'none';
    alreadyClaimedNoteEl.style.display = lastAlreadyClaimed ? '' : 'none';
    return false;
}

function updateShopOwnerBar(visible) {
    const bar = document.getElementById('verify-shop-owner-bar');
    if (!bar) return;
    if (!visible || !lastIsShopOwner || !lastOwnerReceiptId) {
        bar.style.display = 'none';
        return;
    }
    const lc = lastResultData?.lifecycleStatus;
    const isClosed = lc === 'voided' || lc === 'refunded';
    const lifecycleBtn = document.getElementById('verify-shop-owner-lifecycle-btn');
    const openBtn = document.getElementById('verify-shop-owner-open-btn');
    if (lifecycleBtn) {
        lifecycleBtn.style.display = isClosed ? 'none' : '';
        lifecycleBtn.href = `/business?action=lifecycle&receipt=${encodeURIComponent(lastOwnerReceiptId)}`;
    }
    if (openBtn) {
        openBtn.href = lastOwnerReceiptNum
            ? `/business?receipt=${encodeURIComponent(lastOwnerReceiptNum)}`
            : '/business';
    }
    bar.style.display = '';
}

function updateVerifyCta(visible) {
    const ctaHint = document.getElementById('verify-cta-hint');
    const claimActive = updateClaimCard(visible);
    updateShopOwnerBar(visible);
    if (!ctaBtn) return;
    const lc = lastResultData?.lifecycleStatus;
    const isVoidedOrRefunded = lc === 'voided' || lc === 'refunded';
    const isDemo = Boolean(activeDemoMode || lastResultData?.isDemo);
    if (!visible || claimActive || isDemo || (isVoidedOrRefunded && !isUserSignedIn)) {
        ctaBtn.style.display = 'none';
        if (ctaHint) ctaHint.style.display = 'none';
        return;
    }
    if (isUserSignedIn) {
        if (!lastIsOwner) {
            ctaBtn.style.display = 'none';
            if (ctaHint) ctaHint.style.display = 'none';
            return;
        }
        ctaBtn.href = '/dashboard#view-receipts';
        if (ctaIcon) ctaIcon.className = 'fa-solid fa-table-columns';
        if (ctaLabel) ctaLabel.textContent = window.t('cta_open_dashboard');
        if (ctaHint) ctaHint.style.display = 'none';
    } else {
        ctaBtn.href = '/register?redirect=%2Fdashboard';
        if (ctaIcon) ctaIcon.className = 'fa-solid fa-user-plus';
        if (ctaLabel) ctaLabel.textContent = window.t('cta_login_track');
        if (ctaHint) {
            ctaHint.textContent = window.t('cta_login_hint');
            ctaHint.style.display = '';
        }
    }
    ctaBtn.style.display = '';
}

refreshAuthState();
const resultIcon = document.getElementById('result-icon');
const resultTitle = document.getElementById('result-title');
const resultDesc = document.getElementById('result-desc');
const resultBadge = document.getElementById('result-badge');
const resultDetails = document.getElementById('result-details');
const resultReceiptNumber = document.getElementById('result-receipt-number');
const resultReceiptDate = document.getElementById('result-receipt-date');
const resultRegisterDt = document.getElementById('result-register-dt');
const resultRegisterSerial = document.getElementById('result-register-serial');
const resultReceiptAmount = document.getElementById('result-receipt-amount');
const resultReceiptStore = document.getElementById('result-receipt-store');
const resultSellerStatus = document.getElementById('result-seller-status');
const resultItemsRow = document.getElementById('result-items-row');
const resultItemsWrap = document.getElementById('result-items-wrap');
const resultItemsList = document.getElementById('result-items-list');
const resultLifecycleDt = document.getElementById('result-lifecycle-dt');
const resultLifecycleDd = document.getElementById('result-lifecycle-dd');
const resultReasonDt = document.getElementById('result-reason-dt');
const resultReasonDd = document.getElementById('result-reason-dd');
const resultRefundedDt = document.getElementById('result-refunded-dt');
const resultRefundedDd = document.getElementById('result-refunded-dd');
const uploadZone = document.getElementById('upload-zone');
const fileInput = document.getElementById('receipt-file');
const uploadPreview = document.getElementById('upload-preview');
const previewImg = document.getElementById('preview-img');
const previewLoadingText = document.getElementById('preview-loading-text');
const previewRemoveBtn = document.getElementById('preview-remove-btn');
const scanArea = document.getElementById('scan-area');
const scanFileInput = document.getElementById('scan-file-input');
const scanHint = document.getElementById('scan-hint');

let scanLoader = null;
let hashLoader = null;
let activePreviewObjectUrl = null;

function revokePreviewObjectUrl() {
    if (activePreviewObjectUrl) {
        URL.revokeObjectURL(activePreviewObjectUrl);
        activePreviewObjectUrl = null;
    }
}
window.addEventListener('pagehide', revokePreviewObjectUrl);

function setScanLoader(phrases) {
    clearScanLoader();
    if (!scanHint) return;
    scanLoader = new RotatingTextLoader(scanHint, phrases, { interval: 800 });
}

function clearScanLoader() {
    if (scanHint && scanHint._rotatingLoader) {
        scanHint._rotatingLoader.destroy();
    }
    scanLoader = null;
}

function setHashLoading(active) {
    if (active) {
        verifyTabsWrap?.classList.add('is-hidden');
        Object.values(panels).forEach(p => p?.classList.add('done'));
        resultBlockWrapper?.classList.remove('active');
        updateVerifyCta(false);
        hashLoadingBlock?.classList.add('active');
        if (hashLoadingLoader) {
            if (hashLoadingLoader._rotatingLoader) {
                hashLoadingLoader._rotatingLoader.destroy();
            }
            if (typeof RotatingTextLoader !== 'undefined') {
                hashLoader = new RotatingTextLoader(hashLoadingLoader, [
                    window.t('checking_sig'),
                    window.t('forming_result'),
                ], { interval: 900 });
            }
        }
    } else {
        if (hashLoadingLoader && hashLoadingLoader._rotatingLoader) {
            hashLoadingLoader._rotatingLoader.destroy();
        }
        hashLoader = null;
        hashLoadingBlock?.classList.remove('active');
        document.documentElement.classList.remove('verify-auto-hash');
    }
}

const savedTab = sessionStorage.getItem('verify-active-tab');
if (savedTab && savedTab !== 'scan' && panels[savedTab]) {
    tabs.forEach(t => {
        t.classList.remove('active');
        t.setAttribute('aria-selected', 'false');
    });
    Object.values(panels).forEach(p => p?.classList.remove('active'));
    const tab = [...tabs].find(t => t.dataset.tab === savedTab);
    if (tab) {
        tab.classList.add('active');
        tab.setAttribute('aria-selected', 'true');
    }
    if (panels[savedTab]) panels[savedTab].classList.add('active');
}

const verifyTabsIndicator = createSegmentedIndicator(verifyTabsWrap, verifyTabIndicatorEl, {
    itemSelector: '.verify-tab',
});

tabs.forEach(tab => {
    tab.addEventListener('click', () => {
        stopCamera();
        tabs.forEach(t => {
            t.classList.remove('active');
            t.setAttribute('aria-selected', 'false');
        });
        tab.classList.add('active');
        tab.setAttribute('aria-selected', 'true');
        verifyTabsIndicator.update();
        Object.values(panels).forEach(p => {
            p?.classList.remove('active', 'done');
        });
        const target = panels[tab.dataset.tab];
        if (target) target.classList.add('active');
        resultBlockWrapper?.classList.remove('active');
        updateVerifyCta(false);
        lastResultState = null;
        lastResultData = null;
        sessionStorage.setItem('verify-active-tab', tab.dataset.tab);
    });
});

const SHORT_LINK_PATH_RE = /^\/(?:(et|de|fr|es|ru)\/)?r\/([A-Za-z0-9]{8,20})\/?$/i;

function getCleanVerifyPath(pathname = window.location.pathname) {
    const raw = String(pathname || '');
    const match = raw.match(SHORT_LINK_PATH_RE);
    if (!match) return raw || '/verify';
    const pathLang = match[1] ? match[1].toLowerCase() : '';
    const activeLang = pathLang || String(window.getValuonLang ? window.getValuonLang() : 'en').trim().toLowerCase().split(/[-_]/)[0];
    if (activeLang && activeLang !== 'en' && /^(et|de|fr|es|ru)$/.test(activeLang)) {
        return `/${activeLang}/verify`;
    }
    return '/verify';
}

function resetAll() {
    stopCamera();
    setHashLoading(false);
    document.documentElement.classList.remove('verify-auto-hash');
    verifyTabsWrap?.classList.remove('is-hidden');
    activeDemoMode = null;
    if (verifyDemoBar) verifyDemoBar.style.display = 'none';
    delete document.body.dataset.verifyAmbient;
    try {
        const cleanParams = new URLSearchParams(window.location.search);
        ['demo', 'r', 'sig', 'seg', 'signature', 'hash', 'claim', 'c', 'autoclaim', 'open_dash'].forEach((k) => cleanParams.delete(k));
        const nextPath = getCleanVerifyPath(window.location.pathname);
        const nextSearch = cleanParams.toString();
        const nextUrl = nextPath + (nextSearch ? `?${nextSearch}` : '');
        const currentUrl = window.location.pathname + window.location.search + window.location.hash;
        if (nextUrl !== currentUrl) {
            window.history.replaceState(null, '', nextUrl);
        }
    } catch (_) { /* ignore */ }
    lastResultState = null;
    lastResultData = null;
    lastVerifiedSig = '';
    lastVerifiedShortCode = '';
    pendingRetryTarget = null;
    pendingRetryFile = null;
    if (retryRequestBtn) retryRequestBtn.style.display = 'none';
    resetClaimState({ clearStorage: true });
    try {
        sessionStorage.removeItem(VERIFY_SESSION_SIG_KEY);
        sessionStorage.removeItem(VERIFY_SESSION_SHORT_KEY);
    } catch (_) { /* ignore */ }
    setVerifyCardFlipped(false, { instant: true });
    if (frontTopbarEl) frontTopbarEl.style.display = 'none';
    if (cryptoPosRowEl) cryptoPosRowEl.style.display = 'none';
    if (cryptoVersionEl) {
        cryptoVersionEl.textContent = '—';
        cryptoVersionEl.classList.remove('verify-crypto-chip--legacy');
    }
    if (cryptoScopeEl) cryptoScopeEl.textContent = '—';
    Object.values(panels).forEach(p => p?.classList.remove('done'));
    resultBlockWrapper?.classList.remove('active');
    updateVerifyCta(false);
    if (copyBtn) {
        copyBtn.style.display = 'none';
        copyBtn.classList.remove('copied');
        const span = copyBtn.querySelector('span');
        if (span) span.textContent = window.t('copy_btn');
    }
    if (copyLinkBtn) {
        copyLinkBtn.style.display = 'none';
        copyLinkBtn.classList.remove('copied');
        const span = copyLinkBtn.querySelector('span');
        if (span) span.textContent = window.t('copy_link_btn');
    }
    renderRecentVerifications();
    const lastTab = sessionStorage.getItem('verify-active-tab') || 'scan';
    tabs.forEach(t => {
        const isActive = t.dataset.tab === lastTab;
        t.classList.toggle('active', isActive);
        t.setAttribute('aria-selected', String(isActive));
    });
    Object.values(panels).forEach(p => p?.classList.remove('active'));
    if (panels[lastTab]) panels[lastTab].classList.add('active');
    verifyTabsIndicator.update(true);
    uploadZone?.classList.remove('has-file');
    uploadPreview?.classList.remove('active', 'is-loading', 'is-loaded');
    revokePreviewObjectUrl();
    if (previewImg) {
        previewImg.onload = null;
        previewImg.onerror = null;
        previewImg.removeAttribute('src');
    }
    fileInput.value = '';
    scanFileInput.value = '';
    if (codeInput) codeInput.value = '';
    scanArea?.classList.remove('has-qr');
    const icon = scanArea?.querySelector('.scanner-content i');
    if (icon) icon.className = 'fa-solid fa-qrcode';
    if (scanHint) {
        clearScanLoader();
        scanHint.textContent = window.t('scan_hint');
    }
}

retryRequestBtn?.addEventListener('click', () => {
    if (verifying) return;
    if (pendingRetryFile) {
        const retryFile = pendingRetryFile;
        verifyUploadedFile(retryFile);
        return;
    }
    if (!pendingRetryTarget) return;
    const target = { ...pendingRetryTarget };
    verifyReceiptByHash(target.sig || '', { shortCode: target.shortCode || '' });
});

retryBtn?.addEventListener('click', resetAll);

function showLoading(btn, loading) {
    if (!btn) return;
    if (loading) {
        if (!btn.dataset.original) btn.dataset.original = btn.innerHTML;
        btn.disabled = true;
        btn.innerHTML = '<i class="fa-solid fa-circle-notch fa-spin"></i> ' + window.t('verifying');
    } else {
        btn.disabled = false;
        btn.innerHTML = btn.dataset.original || btn.innerHTML;
        btn.querySelectorAll('[data-i18n]').forEach((el) => {
            const key = el.getAttribute('data-i18n');
            if (key && typeof window.t === 'function') el.textContent = window.t(key);
        });
    }
}

function safeDecode(v) {
    try { return decodeURIComponent(v); } catch { return v; }
}

function extractFiscalSignature(raw) {
    if (!raw || typeof raw !== 'string') return '';
    const text = raw.trim();
    if (!text) return '';

    // 1. URL format (e.g. https://valuon.app/verify.html?sig=... or ?seg=...)
    if (text.includes('?') || text.includes('#') || text.startsWith('http://') || text.startsWith('https://')) {
        const queryMatch = text.match(/[?&](?:sig|seg|signature|hash)=([^&#]+)/i);
        if (queryMatch && queryMatch[1]) {
            return safeDecode(queryMatch[1]).trim();
        }
        const hashMatch = text.match(/#(?:[^&]*&)?(?:sig|seg|signature|hash)=([^&#]+)/i);
        if (hashMatch && hashMatch[1]) {
            return safeDecode(hashMatch[1]).trim();
        }
    }

    // 2. JSON format (e.g. {"fiscal_hash":"..."})
    if (text.startsWith('{') && text.endsWith('}')) {
        try {
            const parsed = JSON.parse(text);
            const val = parsed.fiscal_hash || parsed.sig || parsed.signature || parsed.hash;
            if (val) return String(val).trim();
        } catch (_) { }
    }

    // 3. Legacy pipe-delimited format (RECEIPT:...|SELLER:...|SIG:...)
    if (text.includes('|') && /SIG:/i.test(text)) {
        const parts = text.split('|');
        for (const part of parts) {
            const idx = part.indexOf(':');
            if (idx === -1) continue;
            const k = part.slice(0, idx).trim().toUpperCase();
            if (k === 'SIG' || k === 'SIGNATURE') {
                return safeDecode(part.slice(idx + 1)).trim();
            }
        }
    }

    // 4. Raw base64 Ed25519 signature
    if (/^[A-Za-z0-9+/=_-]{40,128}$/.test(text)) {
        return text;
    }

    return '';
}

function extractClaimTokenFromText(text) {
    if (!text || typeof text !== 'string') return '';
    const m = text.match(/[?&#](?:claim|c)=([A-Za-z0-9_-]{16,128})/i);
    return m && m[1] ? safeDecode(m[1]).trim() : '';
}

function extractShortCodeFromText(text) {
    if (!text || typeof text !== 'string') return '';
    const pathMatch = text.match(/\/r\/([A-Za-z0-9]{8,20})(?:[?#/]|$)/i);
    if (pathMatch && pathMatch[1]) return pathMatch[1].trim();
    const queryMatch = text.match(/[?&#]r=([A-Za-z0-9]{8,20})(?:[&#]|$)/i);
    if (queryMatch && queryMatch[1]) return queryMatch[1].trim();
    const bare = text.trim();
    if (/^[A-Za-z0-9]{10,16}$/.test(bare)) return bare;
    return '';
}

function parseQRData(text) {
    if (!text || typeof text !== 'string') {
        return { serial: '', date: '', vat: 0, total: 0, taxId: '', shopId: '', signature: '', shortCode: '', claimToken: '' };
    }
    const clean = text.trim();
    const signature = extractFiscalSignature(clean);
    const shortCode = extractShortCodeFromText(clean);
    const claimToken = extractClaimTokenFromText(clean);

    // Parse legacy fields for backward compatibility if present
    const map = {};
    if (clean.includes('|')) {
        const parts = clean.split('|');
        for (const part of parts) {
            const idx = part.indexOf(':');
            if (idx === -1) continue;
            map[part.slice(0, idx).trim().toUpperCase()] = part.slice(idx + 1);
        }
    }

    return {
        serial: safeDecode(map['RECEIPT'] || ''),
        date: safeDecode(map['DATE'] || ''),
        vat: parseFloat(map['TAX']) || 0,
        total: parseFloat(map['TOTAL']) || 0,
        taxId: safeDecode(map['SELLER'] || ''),
        shopId: safeDecode(map['SHOP_ID'] || ''),
        signature: signature || safeDecode(map['SIG'] || ''),
        shortCode,
        claimToken,
    };
}

// Share one decoder request across image uploads and the live camera.
let qrDecoderPromise;
function loadQrDecoder() {
    if (window.jsQR) return Promise.resolve(true);
    if (!qrDecoderPromise) {
        qrDecoderPromise = new Promise(resolve => {
            const script = document.createElement('script');
            script.src = 'https://cdn.jsdelivr.net/npm/jsqr@1.4.0/dist/jsQR.min.js';
            script.integrity = 'sha384-hStSInNIZ8ljtOVrmrgf7zdHMapaLBWoSnPTtF0nzsybp4+LuhDz6sHuEVpWIX8o';
            script.crossOrigin = 'anonymous';
            const finish = () => {
                clearTimeout(timer);
                script.remove();
                resolve(typeof window.jsQR === 'function');
            };
            const timer = setTimeout(finish, 10000);
            script.onload = script.onerror = finish;
            document.head.appendChild(script);
        }).finally(() => { qrDecoderPromise = null; });
    }
    return qrDecoderPromise;
}

let barcodeDetectorPromise = null;

function getBarcodeDetector() {
    if (barcodeDetectorPromise !== null) return barcodeDetectorPromise;
    if (typeof window === 'undefined' || typeof window.BarcodeDetector !== 'function') {
        barcodeDetectorPromise = Promise.resolve(null);
        return barcodeDetectorPromise;
    }
    barcodeDetectorPromise = (async () => {
        try {
            if (typeof window.BarcodeDetector.getSupportedFormats === 'function') {
                const formats = await window.BarcodeDetector.getSupportedFormats();
                if (!Array.isArray(formats) || !formats.includes('qr_code')) return null;
            }
            return new window.BarcodeDetector({ formats: ['qr_code'] });
        } catch (_) {
            return null;
        }
    })();
    return barcodeDetectorPromise;
}

async function detectQrFromCanvas(canvasEl, ctx) {
    const detector = await getBarcodeDetector();
    if (detector) {
        try {
            const barcodes = await detector.detect(canvasEl);
            const hit = Array.isArray(barcodes) ? barcodes.find((b) => b && b.rawValue) : null;
            if (hit) {
                const pts = Array.isArray(hit.cornerPoints) && hit.cornerPoints.length >= 4
                    ? hit.cornerPoints
                    : null;
                const box = hit.boundingBox;
                const location = pts
                    ? {
                        topLeftCorner: pts[0],
                        topRightCorner: pts[1],
                        bottomRightCorner: pts[2],
                        bottomLeftCorner: pts[3],
                    }
                    : (box ? {
                        topLeftCorner: { x: box.x, y: box.y },
                        topRightCorner: { x: box.x + box.width, y: box.y },
                        bottomRightCorner: { x: box.x + box.width, y: box.y + box.height },
                        bottomLeftCorner: { x: box.x, y: box.y + box.height },
                    } : null);
                return { data: hit.rawValue, location };
            }
        } catch (_) { /* fall through to jsQR */ }
    }

    if (!window.jsQR) return null;
    const imageData = ctx.getImageData(0, 0, canvasEl.width, canvasEl.height);
    const code = window.jsQR(imageData.data, canvasEl.width, canvasEl.height, { inversionAttempts: 'attemptBoth' });
    return code ? { data: code.data, location: code.location || null } : null;
}

async function decodeQRFromImage(img, maxSize = 1024) {
    const natW = img.naturalWidth || img.width;
    const natH = img.naturalHeight || img.height;
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d', { willReadFrequently: true });

    const scanRegion = async (sx, sy, sw, sh, targetMax) => {
        let w = sw;
        let h = sh;
        if (w > targetMax || h > targetMax) {
            const scale = targetMax / Math.max(w, h);
            w = Math.max(1, Math.round(w * scale));
            h = Math.max(1, Math.round(h * scale));
        }
        canvas.width = w;
        canvas.height = h;
        ctx.drawImage(img, sx, sy, sw, sh, 0, 0, w, h);
        const code = await detectQrFromCanvas(canvas, ctx);
        return code ? code.data : null;
    };

    // Pass 1: fast scan at maxSize (1024px)
    const pass1 = await scanRegion(0, 0, natW, natH, maxSize);
    if (pass1) return pass1;

    // Pass 2: high-res scan at 2048px for small QR codes on smartphone photos
    if (Math.max(natW, natH) > maxSize) {
        const pass2 = await scanRegion(0, 0, natW, natH, 2048);
        if (pass2) return pass2;
    }

    // Pass 3: bottom-half crop (where receipt QR codes usually sit) at high resolution
    if (natH >= 600) {
        const cropY = Math.floor(natH * 0.45);
        const cropH = natH - cropY;
        const pass3 = await scanRegion(0, cropY, natW, cropH, 2048);
        if (pass3) return pass3;
    }

    return null;
}

let pdfJsLoadPromise = null;

function ensurePdfJsLoaded() {
    if (typeof window.pdfjsLib !== 'undefined') {
        if (!window.pdfjsLib.GlobalWorkerOptions.workerSrc) {
            window.pdfjsLib.GlobalWorkerOptions.workerSrc = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js';
        }
        return Promise.resolve(window.pdfjsLib);
    }
    if (!pdfJsLoadPromise) {
        pdfJsLoadPromise = new Promise((resolve, reject) => {
            const s = document.createElement('script');
            s.src = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js';
            s.integrity = 'sha384-/1qUCSGwTur9vjf/z9lmu/eCUYbpOTgSjmpbMQZ1/CtX2v/WcAIKqRv+U1DUCG6e';
            s.crossOrigin = 'anonymous';
            s.onload = () => {
                if (typeof window.pdfjsLib !== 'undefined') {
                    window.pdfjsLib.GlobalWorkerOptions.workerSrc = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js';
                    resolve(window.pdfjsLib);
                } else {
                    s.remove();
                    const err = new Error('pdfjsLib unavailable after load');
                    err.code = 'PDF_LIB_LOAD_FAILED';
                    reject(err);
                }
            };
            s.onerror = () => {
                s.remove();
                const err = new Error('Failed to load pdf.js');
                err.code = 'PDF_LIB_LOAD_FAILED';
                reject(err);
            };
            document.head.appendChild(s);
        }).catch((err) => {
            pdfJsLoadPromise = null;
            throw err;
        });
    }
    return pdfJsLoadPromise;
}

function isPdfFile(file) {
    return Boolean(file && (file.type === 'application/pdf' || /\.pdf$/i.test(file.name || '')));
}

function isAllowedUploadFile(file) {
    const allowedTypes = ['image/jpeg', 'image/png', 'image/gif', 'image/webp', 'application/pdf'];
    return Boolean(file && (allowedTypes.includes(file.type) || isPdfFile(file) || /\.(?:jpe?g|png|gif|webp)$/i.test(file.name || '')));
}

async function decodeQR(file) {
    await loadQrDecoder();
    if (isPdfFile(file)) {
        let pdf = null;
        try {
            const pdfjsLib = await ensurePdfJsLoaded();
            const buf = await file.arrayBuffer();
            pdf = await pdfjsLib.getDocument({ data: buf }).promise;
            const maxPages = Math.min(pdf.numPages, 20);
            const pagesToScan = [];
            for (let i = pdf.numPages; i >= 1 && pagesToScan.length < maxPages; i--) {
                pagesToScan.push(i);
            }
            for (const scale of [2, 3]) {
                for (const pageNum of pagesToScan) {
                    const page = await pdf.getPage(pageNum);
                    const viewport = page.getViewport({ scale });
                    const canvas = document.createElement('canvas');
                    canvas.width = viewport.width;
                    canvas.height = viewport.height;
                    const ctx = canvas.getContext('2d', { willReadFrequently: true });
                    await page.render({ canvasContext: ctx, viewport }).promise;
                    const code = await detectQrFromCanvas(canvas, ctx);
                    if (code && code.data) return code.data;
                }
            }
            return null;
        } catch (e) {
            logError('verify:pdfDecode', e);
            if (e?.code === 'PDF_LIB_LOAD_FAILED') throw e;
            return null;
        } finally {
            if (pdf) {
                try { await pdf.destroy(); } catch (_) { /* ignore */ }
            }
        }
    }

    const img = new Image();
    const url = URL.createObjectURL(file);
    img.src = url;

    return new Promise((resolve) => {
        img.onload = () => {
            URL.revokeObjectURL(url);
            resolve(decodeQRFromImage(img));
        };
        img.onerror = () => {
            URL.revokeObjectURL(url);
            resolve(null);
        };
    });
}

function normalizeLifecycleStatus(raw) {
    return raw === 'voided' || raw === 'refunded' || raw === 'partially_refunded'
        ? raw
        : 'active';
}

function formatVerifyDate(isoStr) {
    if (!isoStr) return '';
    const trimmed = String(isoStr).trim();
    const dateOnly = /^(\d{4})-(\d{2})-(\d{2})$/.exec(trimmed);
    const d = dateOnly
        ? new Date(Number(dateOnly[1]), Number(dateOnly[2]) - 1, Number(dateOnly[3]))
        : new Date(trimmed);
    if (Number.isNaN(d.getTime())) return '';
    return d.toLocaleDateString(window.getVerifyLocale(), {
        day: 'numeric', month: 'numeric', year: 'numeric',
    });
}

function setRowVisibility(dtEl, ddEl, visible, text = '—') {
    if (dtEl) dtEl.style.display = visible ? '' : 'none';
    if (ddEl) {
        ddEl.style.display = visible ? '' : 'none';
        if (visible) ddEl.textContent = text;
    }
}

function buildViewDataFromVerified(receipt, shop) {
    const locale = window.getVerifyLocale();
    const currency = receipt.currency || 'EUR';
    const lifecycleStatus = normalizeLifecycleStatus(receipt.lifecycleStatus ?? receipt.lifecycle_status);
    const statusChangedAt = receipt.statusChangedAt ?? receipt.status_changed_at ?? null;
    const statusReason = String(receipt.statusReason ?? receipt.status_reason ?? '').trim() || null;
    const refundedNum = parseFloat(receipt.refundedAmount ?? receipt.refunded_amount ?? 0);
    const refundedAmountNum = Number.isFinite(refundedNum) && refundedNum > 0 ? refundedNum : 0;

    const dateStr = formatVerifyDate(receipt.purchaseDate) || '—';
    const statusDateStr = formatVerifyDate(statusChangedAt);
    const gross = parseFloat(receipt.grossTotal);
    const amount = Number.isFinite(gross) ? window.formatCurrency(gross, currency, locale) : '—';
    const remainingNum = (lifecycleStatus === 'partially_refunded' && Number.isFinite(gross) && refundedAmountNum > 0 && gross > refundedAmountNum)
        ? Math.max(0, gross - refundedAmountNum)
        : null;
    const activeAmountFormatted = remainingNum !== null
        ? window.formatCurrency(remainingNum, currency, locale)
        : null;
    const refundedFormatted = refundedAmountNum > 0
        ? `−${window.formatCurrency(refundedAmountNum, currency, locale)}`
        : null;

    const sellerStatus = receipt.status === 'verified'
        ? window.t('seller_verified')
        : window.t('seller_pending');

    const items = Array.isArray(receipt.items) ? receipt.items : [];
    const receiptNum = receipt.receiptNumber ? `#RCP-${receipt.receiptNumber}` : null;
    const registerSerial = receipt.posSerial || receipt.pos_serial || null;
    const safeLogoPath = typeof shop?.logoPath === 'string'
        ? shop.logoPath.split('/').filter(s => s && s !== '.' && s !== '..').map(encodeURIComponent).join('/')
        : '';
    const shopLogoUrl = safeLogoPath
        ? `${SUPABASE_URL}/storage/v1/object/public/shop-logos/${safeLogoPath}`
        : null;

    let lifecycleLabel = null;
    if (lifecycleStatus === 'voided') {
        lifecycleLabel = window.t('lifecycle_status_voided');
    } else if (lifecycleStatus === 'refunded') {
        lifecycleLabel = window.t('lifecycle_status_refunded');
    } else if (lifecycleStatus === 'partially_refunded') {
        lifecycleLabel = window.t('lifecycle_status_partially_refunded');
    }
    if (lifecycleLabel && statusDateStr) {
        lifecycleLabel = `${lifecycleLabel} · ${statusDateStr}`;
    }

    const currencyCode = String(receipt?.currency || 'EUR').toUpperCase();
    const netNum = parseFloat(receipt?.netTotal ?? receipt?.net_total);
    const vatNum = parseFloat(receipt?.vatAmount ?? receipt?.vat_amount);
    const hasVatBreakdown = Number.isFinite(netNum) && Number.isFinite(vatNum) && (vatNum > 0 || netNum > 0);
    const fmtMoneyLocal = (val) => (typeof window.formatCurrency === 'function'
        ? window.formatCurrency(val, currencyCode, locale)
        : `${Number(val).toFixed(2)} ${currencyCode}`);

    const rawRefundEvents = Array.isArray(receipt?.refundEvents)
        ? receipt.refundEvents
        : (Array.isArray(receipt?.refund_events) ? receipt.refund_events : []);
    const refundEventCount = rawRefundEvents.filter((ev) => {
        const et = String(ev?.eventType ?? ev?.event_type ?? '');
        return et === 'partially_refunded' || et === 'refunded' || et === 'voided';
    }).length;

    const sellerDisplay = resolveReceiptSellerDisplay(receipt || {}, shop || {}, { lang: (window.getValuonLang ? window.getValuonLang() : 'en') });
    return {
        receiptNumber: receiptNum || '—',
        items,
        currency: currencyCode,
        purchaseDateRaw: receipt?.purchaseDate || receipt?.purchase_date || null,
        date: dateStr,
        amount,
        activeAmountFormatted,
        netTotalFormatted: hasVatBreakdown ? fmtMoneyLocal(netNum) : null,
        vatAmountFormatted: hasVatBreakdown ? fmtMoneyLocal(vatNum) : null,
        hasVatBreakdown,
        store: sellerDisplay.showBranchName
            ? `${sellerDisplay.businessName} · ${sellerDisplay.branchName}`
            : (sellerDisplay.businessName || shop?.shopName || '—'),
        shopTaxId: sellerDisplay.legacyTaxId || null,
        shopAddress: sellerDisplay.address || shop?.address || null,
        shopCountry: sellerDisplay.country || shop?.country || null,
        shopPhone: sellerDisplay.phone || null,
        shopEmail: sellerDisplay.email || null,
        legalLines: sellerDisplay.legalLines || [],
        sigFingerprint: receipt?.sigFingerprint || null,
        sellerStatus,
        shopLogo: shopLogoUrl,
        registerSerial,
        lifecycleStatus,
        lifecycleLabel,
        statusReason,
        refundEventCount,
        refundedFormatted,
    };
}

function computeWarrantyStatus(purchaseDateRaw, wMonths, wDays, warrantyEndDateRaw = null) {
    let end = null;
    if (warrantyEndDateRaw) {
        const endMatch = String(warrantyEndDateRaw).trim().match(/^(\d{4})-(\d{2})-(\d{2})$/);
        if (endMatch) {
            end = new Date(Number(endMatch[1]), Number(endMatch[2]) - 1, Number(endMatch[3]));
        }
    }
    if (!end) {
        if (!purchaseDateRaw || (wMonths <= 0 && wDays <= 0)) return null;
        const rawStr = String(purchaseDateRaw).trim();
        const dateOnlyMatch = rawStr.match(/^(\d{4})-(\d{2})-(\d{2})$/);
        let baseYear, baseMonth, baseDay;
        if (dateOnlyMatch) {
            baseYear = Number(dateOnlyMatch[1]);
            baseMonth = Number(dateOnlyMatch[2]) - 1;
            baseDay = Number(dateOnlyMatch[3]);
        } else {
            const parsed = new Date(rawStr);
            if (Number.isNaN(parsed.getTime())) return null;
            // Match Postgres receipt_items.purchase_date (UTC date of business_receipts.purchase_date)
            baseYear = parsed.getUTCFullYear();
            baseMonth = parsed.getUTCMonth();
            baseDay = parsed.getUTCDate();
        }
        end = new Date(baseYear, baseMonth, baseDay);
        if (wDays > 0) {
            end.setDate(end.getDate() + wDays);
        } else if (wMonths > 0) {
            const targetMonth = end.getMonth() + wMonths;
            const origDay = end.getDate();
            end.setDate(1);
            end.setMonth(targetMonth);
            const maxDay = new Date(end.getFullYear(), end.getMonth() + 1, 0).getDate();
            end.setDate(Math.min(origDay, maxDay));
        }
    }
    if (Number.isNaN(end.getTime())) return null;
    const now = new Date();
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const loc = typeof window.getValuonLocale === 'function' ? window.getValuonLocale() : 'en-GB';
    const formatted = end.toLocaleDateString(loc, { year: 'numeric', month: '2-digit', day: '2-digit' });
    return {
        endDate: end,
        isActive: end.getTime() >= today.getTime(),
        formatted,
    };
}

let lastVerifiedAt = null;

function showResult(status, data, { isRerender = false, retryable = false, errorKey = '' } = {}) {
    if (!resultBlock) return;
    if (!isRerender) {
        stopCamera();
        clearScanLoader();
        setHashLoading(false);
        lastVerifiedAt = new Date();
    }

    Object.values(panels).forEach(p => p?.classList.add('done'));
    resultBlockWrapper?.classList.add('active');
    retryBtn && (retryBtn.style.display = '');
    copyBtn && (copyBtn.style.display = '');
    resultBlock.className = 'verify-result verify-flip-face verify-flip-front';

    const isDemo = Boolean(status === 'success' && data && data.isDemo);
    if (verifyDemoBar) {
        verifyDemoBar.style.display = isDemo ? '' : 'none';
        if (isDemo && verifyDemoSegBtns.length) {
            const curMode = data.demoMode || 'active';
            verifyDemoSegBtns.forEach((btn) => {
                const isActive = btn.dataset.demoMode === curMode;
                btn.classList.toggle('active', isActive);
                btn.setAttribute('aria-selected', isActive ? 'true' : 'false');
            });
        }
    }

    if (status === 'success' && data && data.receipt) {
        const lcRaw = data.receipt.lifecycleStatus || data.receipt.lifecycle_status || 'active';
        if (lcRaw === 'refunded' || lcRaw === 'voided') {
            document.body.dataset.verifyAmbient = 'danger';
        } else if (lcRaw === 'partially_refunded') {
            document.body.dataset.verifyAmbient = 'warning';
        } else {
            document.body.dataset.verifyAmbient = 'success';
        }
    } else {
        document.body.dataset.verifyAmbient = 'danger';
    }

    lastResultState = { status, raw: data, retryable: Boolean(retryable), errorKey: errorKey || '' };
    const sigHeroEl = document.getElementById('verify-sig-hero');
    if (sigHeroEl) sigHeroEl.style.display = 'none';

    if (status === 'success' && data && data.receipt) {
        const view = buildViewDataFromVerified(data.receipt, data.shop);
        lastResultData = view;

        const lc = view.lifecycleStatus;
        if (lc === 'voided') {
            resultBlock.classList.add('voided');
            resultIcon.className = 'fa-solid fa-ban';
            resultTitle.textContent = window.t('result_voided_title');
            resultDesc.textContent = window.t('result_voided_desc');
            resultBadge.className = 'verify-badge voided';
            resultBadge.textContent = window.t('result_voided_badge');
        } else if (lc === 'refunded') {
            resultBlock.classList.add('refunded');
            resultIcon.className = 'fa-solid fa-rotate-left';
            resultTitle.textContent = window.t('result_refunded_title');
            resultDesc.textContent = window.t('result_refunded_desc');
            resultBadge.className = 'verify-badge refunded';
            resultBadge.textContent = window.t('result_refunded_badge');
        } else if (lc === 'partially_refunded') {
            resultBlock.classList.add('partial');
            resultIcon.className = 'fa-solid fa-rotate-left';
            resultTitle.textContent = window.t('result_partial_title');
            resultDesc.textContent = window.t('result_partial_desc');
            resultBadge.className = 'verify-badge partial';
            resultBadge.textContent = window.t('result_partial_badge');
        } else {
            resultBlock.classList.add('success');
            resultIcon.className = 'fa-solid fa-circle-check';
            resultTitle.textContent = window.t('result_success_title');
            resultDesc.textContent = window.t('result_success_desc');
            resultBadge.className = 'verify-badge verified';
            resultBadge.textContent = window.t('result_success_badge');
        }

        if (resultDetails) resultDetails.style.display = 'block';
        setRowVisibility(resultLifecycleDt, resultLifecycleDd, lc !== 'active' && !!view.lifecycleLabel, view.lifecycleLabel || '—');
        if (resultReasonDt) {
            const reasonKey = (view.refundEventCount || 0) > 1 ? 'detail_last_refund_reason' : 'detail_reason';
            resultReasonDt.setAttribute('data-i18n', reasonKey);
            resultReasonDt.textContent = window.t(reasonKey) || (reasonKey === 'detail_last_refund_reason' ? 'Last refund reason' : 'Reason');
        }
        setRowVisibility(resultReasonDt, resultReasonDd, lc !== 'active' && !!view.statusReason, view.statusReason || '—');
        setRowVisibility(
            resultRefundedDt,
            resultRefundedDd,
            (lc === 'partially_refunded' || lc === 'refunded') && !!view.refundedFormatted,
            view.refundedFormatted || '—'
        );

        resultReceiptNumber.textContent = view.receiptNumber || '—';
        resultReceiptDate.textContent = view.date || '—';
        if (resultRegisterSerial) {
            const regVal = view.registerSerial ? String(view.registerSerial).trim() : '';
            if (regVal) {
                resultRegisterSerial.textContent = regVal;
                resultRegisterSerial.style.display = '';
                if (resultRegisterDt) resultRegisterDt.style.display = '';
            } else {
                resultRegisterSerial.textContent = '';
                resultRegisterSerial.style.display = 'none';
                if (resultRegisterDt) resultRegisterDt.style.display = 'none';
            }
        }
        resultReceiptAmount.classList.remove('amount-struck', 'has-partial-split');
        if (lc === 'partially_refunded' && view.activeAmountFormatted && view.amount && view.amount !== '—') {
            resultReceiptAmount.textContent = '';
            resultReceiptAmount.classList.add('has-partial-split');
            const origSpan = document.createElement('span');
            origSpan.className = 'amount-original-struck';
            origSpan.textContent = view.amount;
            const activeSpan = document.createElement('span');
            activeSpan.className = 'amount-active-net';
            activeSpan.textContent = view.activeAmountFormatted;
            resultReceiptAmount.append(origSpan, activeSpan);
        } else {
            resultReceiptAmount.textContent = view.amount || '—';
            if (lc === 'voided' || lc === 'refunded') {
                void resultReceiptAmount.offsetWidth;
                resultReceiptAmount.classList.add('amount-struck');
            }
        }
        const breakdownEl = document.getElementById('result-amount-breakdown');
        if (breakdownEl) {
            if (view.hasVatBreakdown && view.netTotalFormatted && view.vatAmountFormatted) {
                const netLbl = window.t('detail_net') || 'Net';
                const vatLbl = window.t('detail_vat') || 'VAT';
                breakdownEl.textContent = `${netLbl}: ${view.netTotalFormatted} · ${vatLbl}: ${view.vatAmountFormatted}`;
                breakdownEl.style.display = '';
            } else {
                breakdownEl.textContent = '';
                breakdownEl.style.display = 'none';
            }
        }

        const storeNameEl = document.getElementById('result-shop-name') || resultReceiptStore.querySelector('span');
        if (storeNameEl) storeNameEl.textContent = view.store || '—';
        const shopMetaEl = document.getElementById('result-shop-meta');
        if (shopMetaEl) {
            const metaParts = [];
            if (view.shopTaxId) {
                const taxLbl = window.t('detail_tax_id') || 'Tax ID';
                metaParts.push(`${taxLbl}: ${view.shopTaxId}`);
            }
            const locParts = [view.shopAddress, view.shopCountry].filter(Boolean);
            if (locParts.length > 0) metaParts.push(locParts.join(', '));
            const contactParts = [view.shopPhone, view.shopEmail].filter(Boolean);
            if (contactParts.length > 0) metaParts.push(contactParts.join(' · '));
            if (Array.isArray(view.legalLines) && view.legalLines.length > 0) {
                metaParts.push(...view.legalLines);
            }
            if (metaParts.length > 0) {
                shopMetaEl.textContent = metaParts.join(' · ');
                shopMetaEl.style.display = '';
            } else {
                shopMetaEl.textContent = '';
                shopMetaEl.style.display = 'none';
            }
        }
        resultSellerStatus.textContent = view.sellerStatus || '—';

        // Shop logo
        const logoImg = document.getElementById('result-shop-logo');
        if (logoImg && view.shopLogo) {
            logoImg.onerror = () => { logoImg.style.display = 'none'; };
            logoImg.src = view.shopLogo;
            logoImg.style.display = 'inline-block';
        } else if (logoImg) {
            logoImg.style.display = 'none';
        }

        // Signature centered Valuon receipt hero
        if (sigHeroEl) {
            const sigShopEl = document.getElementById('verify-sig-shop');
            const sigAmtEl = document.getElementById('verify-sig-amount');
            const sigDateEl = document.getElementById('verify-sig-date');
            const sigLogoImg = document.getElementById('verify-sig-logo');
            const sigInitEl = document.getElementById('verify-sig-initials');
            const storeText = String(view.store || 'Valuon').trim();
            const words = storeText.split(/[\s\-_/]+/).filter(Boolean);
            const initStr = words.length >= 2 ? (words[0][0] + words[1][0]).toUpperCase() : storeText.slice(0, 2).toUpperCase();
            if (sigInitEl) sigInitEl.textContent = initStr || 'V';
            if (sigLogoImg && view.shopLogo) {
                sigLogoImg.onerror = () => { sigLogoImg.style.display = 'none'; };
                sigLogoImg.src = view.shopLogo;
                sigLogoImg.style.display = 'block';
            } else if (sigLogoImg) {
                sigLogoImg.style.display = 'none';
            }
            if (sigShopEl) sigShopEl.textContent = storeText;
            if (sigAmtEl) {
                sigAmtEl.textContent = view.amount || '—';
                sigAmtEl.classList.toggle('is-striked', lc === 'voided' || lc === 'refunded');
            }
            if (sigDateEl) sigDateEl.textContent = [view.receiptNumber, view.date].filter(Boolean).join(' · ');
            sigHeroEl.style.display = '';
        }

        const lineItems = Array.isArray(view.items) ? view.items : [];
        if (resultItemsList && resultItemsRow && resultItemsWrap) {
            resultItemsList.innerHTML = '';
            if (lineItems.length > 0) {
                let struckIndex = 0;
                lineItems.forEach(it => {
                    const qty = Math.max(1, parseInt(it.qty, 10) || 1);
                    const refundedQty = Math.max(0, parseInt(it.refunded_qty, 10) || 0);
                    const isItemVoided = lc === 'voided';
                    const isItemFullyReturned = lc === 'refunded' || refundedQty >= qty;
                    const isItemPartiallyReturned = !isItemVoided && !isItemFullyReturned && refundedQty > 0;
                    const isStruck = isItemVoided || isItemFullyReturned;

                    const li = document.createElement('li');
                    li.className = 'verify-item-li' + (isStruck ? ' is-struck' : '');
                    if (isStruck) {
                        li.style.setProperty('--strike-delay', `${160 + struckIndex * 95}ms`);
                        struckIndex += 1;
                    }

                    const mainRow = document.createElement('div');
                    mainRow.className = 'verify-item-main';

                    const leftWrap = document.createElement('span');
                    leftWrap.className = 'verify-item-left';

                    const nameSpan = document.createElement('span');
                    nameSpan.className = 'verify-item-name';
                    nameSpan.textContent = `${it.item_name || '—'} × ${qty}`;
                    leftWrap.appendChild(nameSpan);

                    if (it.item_kind === 'service') {
                        const svcPill = document.createElement('span');
                        svcPill.className = 'verify-item-pill is-service';
                        const svcLabel = window.t?.('item_kind_service');
                        svcPill.textContent = (svcLabel && svcLabel !== 'item_kind_service') ? svcLabel : 'Service';
                        leftWrap.appendChild(svcPill);
                    }

                    if (isItemVoided) {
                        const pill = document.createElement('span');
                        pill.className = 'verify-item-pill is-void';
                        pill.textContent = window.t('item_status_voided');
                        leftWrap.appendChild(pill);
                    } else if (isItemFullyReturned) {
                        const pill = document.createElement('span');
                        pill.className = 'verify-item-pill is-refunded';
                        pill.textContent = window.t('item_status_returned');
                        leftWrap.appendChild(pill);
                    } else if (isItemPartiallyReturned) {
                        const pill = document.createElement('span');
                        pill.className = 'verify-item-pill is-partial';
                        pill.textContent = window.t('item_status_partial').replace('{n}', String(refundedQty));
                        leftWrap.appendChild(pill);
                    }

                    mainRow.appendChild(leftWrap);

                    const itemGross = parseFloat(it.gross_total);
                    if (Number.isFinite(itemGross)) {
                        const priceSpan = document.createElement('span');
                        priceSpan.className = 'verify-item-price';
                        const curLang = window.getValuonLang ? window.getValuonLang() : 'en';
                        priceSpan.textContent = typeof window.formatCurrency === 'function'
                            ? window.formatCurrency(itemGross, view.currency || 'EUR', curLang)
                            : `${itemGross.toFixed(2)} ${view.currency || 'EUR'}`;
                        mainRow.appendChild(priceSpan);
                    }

                    li.appendChild(mainRow);

                    const serialStr = typeof it.serial_number === 'string' ? it.serial_number.trim() : '';
                    if (serialStr) {
                        const snSpan = document.createElement('span');
                        snSpan.className = 'verify-item-serial';
                        const snPrefixRaw = typeof window.t === 'function' ? window.t('item_serial_prefix') : '';
                        const snPrefix = (snPrefixRaw && snPrefixRaw !== 'item_serial_prefix') ? snPrefixRaw : 'IMEI / S/N';
                        snSpan.textContent = `${snPrefix}: ${serialStr}`;
                        if (it.serial_masked) {
                            const maskedHintRaw = typeof window.t === 'function' ? window.t('item_serial_masked_hint') : '';
                            const maskedHint = (maskedHintRaw && maskedHintRaw !== 'item_serial_masked_hint')
                                ? maskedHintRaw
                                : 'Sign in as the receipt owner or merchant to view the full serial number';
                            snSpan.title = maskedHint;
                            snSpan.setAttribute('aria-label', `${snPrefix}: ${serialStr}. ${maskedHint}`);
                        }
                        li.appendChild(snSpan);
                    }

                    const wDays = Math.trunc(Number(it.warranty_days ?? it.warrantyDays ?? 0) || 0);
                    const wMonths = Math.trunc(Number(it.warranty_months ?? it.warrantyMonths ?? 0) || 0);
                    if (wDays > 0 || wMonths > 0) {
                        const wSpan = document.createElement('span');
                        const wBase = wDays > 0
                            ? `${wDays} ${window.t('items_warranty_days_suffix')}`
                            : `${wMonths} ${window.t('items_warranty_suffix')}`;
                        if (isStruck) {
                            wSpan.className = 'verify-item-warranty is-void';
                            wSpan.textContent = `${wBase} · ${window.t('item_warranty_void')}`;
                        } else {
                            const wStatus = computeWarrantyStatus(view.purchaseDateRaw, wMonths, wDays, it.warranty_end_date || it.warrantyEndDate || null);
                            if (wStatus) {
                                wSpan.className = 'verify-item-warranty ' + (wStatus.isActive ? 'is-active' : 'is-expired');
                                const badgeTpl = wStatus.isActive
                                    ? (window.t('warranty_active_until') || 'Active until {date}')
                                    : (window.t('warranty_expired_on') || 'Expired {date}');
                                wSpan.textContent = `${wBase} · ${badgeTpl.replace('{date}', wStatus.formatted)}`;
                            } else {
                                wSpan.className = 'verify-item-warranty';
                                wSpan.textContent = wBase;
                            }
                        }
                        li.appendChild(wSpan);
                    }

                    resultItemsList.appendChild(li);
                });
                resultItemsRow.style.display = '';
                resultItemsWrap.style.display = '';
            } else {
                resultItemsRow.style.display = 'none';
                resultItemsWrap.style.display = 'none';
            }
        }
        const wtBox = document.getElementById('verify-warranty-terms');
        const wtText = document.getElementById('verify-warranty-terms-text');
        const rawWarrantyTerms = typeof data?.receipt?.warrantyTerms === 'string'
            ? data.receipt.warrantyTerms.trim()
            : (typeof data?.shop?.warrantyTerms === 'string' ? data.shop.warrantyTerms.trim() : '');
        if (wtBox && wtText) {
            if (rawWarrantyTerms) {
                wtText.textContent = rawWarrantyTerms;
                wtBox.style.display = '';
            } else {
                wtText.textContent = '';
                wtBox.style.display = 'none';
            }
        }
        renderVerifyTimeline(view, data);
    } else {
        const wtBox = document.getElementById('verify-warranty-terms');
        if (wtBox) wtBox.style.display = 'none';
        lastResultData = null;
        resultBlock.classList.add('failure');
        resultIcon.className = 'fa-solid fa-circle-xmark';
        resultBadge.className = 'verify-badge invalid';

        if (status === 'not-found') {
            resultTitle.textContent = window.t('result_not_found_title');
            resultDesc.textContent = window.t('result_not_found_desc');
            resultBadge.textContent = window.t('result_not_found_badge');
        } else if (status === 'not-valuon') {
            resultBlock.classList.remove('failure');
            resultBlock.classList.add('warning');
            resultIcon.className = 'fa-solid fa-circle-exclamation';
            resultBadge.className = 'verify-badge warning';
            resultTitle.textContent = window.t('result_not_valuon_title');
            resultDesc.textContent = window.t('result_not_valuon_desc');
            resultBadge.textContent = window.t('result_not_valuon_badge');
        } else if (status === 'invalid') {
            resultTitle.textContent = window.t('result_invalid_title');
            resultDesc.textContent = window.t('result_invalid_desc');
            resultBadge.textContent = window.t('result_invalid_badge');
        } else if (status === 'no-qr') {
            resultTitle.textContent = window.t('result_no_qr_title');
            resultDesc.textContent = (typeof data === 'string' && data) || window.t('result_no_qr_desc');
            resultBadge.textContent = window.t('result_error_badge');
        } else {
            resultTitle.textContent = window.t('result_error_title');
            const resolvedErrorDesc = (errorKey ? window.t(errorKey) : '')
                || (typeof data === 'string' && data)
                || window.t('result_error_desc');
            resultDesc.textContent = resolvedErrorDesc;
            resultBadge.textContent = window.t('result_error_badge');
        }
        if (resultDetails) resultDetails.style.display = 'none';
        const tlEl = document.getElementById('verify-timeline');
        if (tlEl) { tlEl.style.display = 'none'; tlEl.textContent = ''; }
    }
    if (status !== 'success') {
        copyBtn && (copyBtn.style.display = 'none');
        copyLinkBtn && (copyLinkBtn.style.display = 'none');
        if (retryable && (lastVerifiedSig || lastVerifiedShortCode || pendingRetryFile)) {
            if (lastVerifiedSig || lastVerifiedShortCode) {
                pendingRetryTarget = {
                    sig: lastVerifiedSig,
                    shortCode: lastVerifiedShortCode,
                };
            }
            if (retryRequestBtn) retryRequestBtn.style.display = '';
        } else {
            pendingRetryTarget = null;
            pendingRetryFile = null;
            if (retryRequestBtn) retryRequestBtn.style.display = 'none';
            try {
                sessionStorage.removeItem(VERIFY_SESSION_SIG_KEY);
                sessionStorage.removeItem(VERIFY_SESSION_SHORT_KEY);
            } catch (_) { /* ignore */ }
        }
        setVerifyCardFlipped(false, { instant: true });
        if (frontTopbarEl) frontTopbarEl.style.display = 'none';
        if (cryptoPosRowEl) cryptoPosRowEl.style.display = 'none';
        updateVerifyCta(false);
        if (!isRerender) haptic([30, 50, 30]);
    } else {
        pendingRetryTarget = null;
        pendingRetryFile = null;
        if (retryRequestBtn) retryRequestBtn.style.display = 'none';
        const sigVal = isDemo ? '' : (data?.receipt?.fiscal_hash || lastVerifiedSig || '');
        const scVal = isDemo ? '' : (data?.receipt?.shortCode || lastVerifiedShortCode || '');
        if (!isDemo && sigVal) {
            lastVerifiedSig = sigVal;
            try { sessionStorage.setItem(VERIFY_SESSION_SIG_KEY, sigVal); } catch (_) { /* ignore */ }
        }
        if (!isDemo && scVal) {
            lastVerifiedShortCode = scVal;
            try { sessionStorage.setItem(VERIFY_SESSION_SHORT_KEY, scVal); } catch (_) { /* ignore */ }
        }
        if (!isDemo && !isRerender && (scVal || sigVal) && lastResultData) {
            saveRecentVerification({
                shortCode: scVal,
                sig: scVal ? '' : sigVal,
                receiptNumber: lastResultData.receiptNumber || '',
                storeName: lastResultData.store || '',
                totalText: lastResultData.amount || '',
                lifecycleStatus: lastResultData.lifecycleStatus || 'active',
            });
        }
        if (copyLinkBtn) {
            copyLinkBtn.style.display = (isDemo || sigVal || scVal) ? '' : 'none';
        }
        const sigDisplay = sigVal ? formatShortSig(sigVal) : (data?.receipt?.sigFingerprint || '');
        if (!isRerender) {
            setVerifyCardFlipped(false, { instant: true });
        }
        if (sigDisplay) {
            const rawSigVer = Number(data?.receipt?.sigVersion ?? data?.receipt?.sig_version);
            const sigVer = rawSigVer === 3 ? 3 : (rawSigVer === 2 ? 2 : 1);
            if (cryptoVersionEl) {
                cryptoVersionEl.textContent = sigVer === 3
                    ? window.t('crypto_version_v3')
                    : (sigVer === 2 ? window.t('crypto_version_v2') : window.t('crypto_version_v1'));
                cryptoVersionEl.classList.toggle('verify-crypto-chip--legacy', sigVer < 2);
            }
            const posVal = data?.receipt?.posSerial || data?.receipt?.pos_serial || '';
            if (cryptoPosRowEl && cryptoPosEl) {
                if (posVal) {
                    cryptoPosEl.textContent = String(posVal);
                    cryptoPosRowEl.style.display = '';
                } else {
                    cryptoPosRowEl.style.display = 'none';
                }
            }
            if (cryptoScopeEl) {
                cryptoScopeEl.textContent = sigVer === 3
                    ? window.t('crypto_scope_v3')
                    : (sigVer === 2 ? window.t('crypto_scope_v2') : window.t('crypto_scope_v1'));
            }
            if (cryptoSigEl) cryptoSigEl.textContent = sigDisplay;
            if (cryptoCopySigBtn) cryptoCopySigBtn.style.display = sigVal ? '' : 'none';
            if (cryptoTimeEl) {
                const loc = typeof window.getValuonLocale === 'function' ? window.getValuonLocale() : 'en-GB';
                const ts = lastVerifiedAt || new Date();
                cryptoTimeEl.textContent = ts.toLocaleString(loc, {
                    year: 'numeric', month: '2-digit', day: '2-digit',
                    hour: '2-digit', minute: '2-digit', second: '2-digit'
                });
            }
            if (frontTopbarEl) frontTopbarEl.style.display = '';
            if (isRerender && isCardFlipped) {
                requestAnimationFrame(() => syncFlipHeight());
            }
        } else {
            if (frontTopbarEl) frontTopbarEl.style.display = 'none';
            if (cryptoPosRowEl) cryptoPosRowEl.style.display = 'none';
        }
        const lcStatus = lastResultData?.lifecycleStatus;
        if (!isRerender) haptic(lcStatus === 'voided' ? [30, 50, 30] : [10, 40, 15]);
        updateVerifyCta(true);
        if (!isRerender) {
            refreshAuthState().then(() => {
                if (lastResultState?.status === 'success' && resultBlockWrapper?.classList.contains('active')) {
                    updateVerifyCta(true);
                }
            });
        }
    }
}

async function verifyReceiptFromQRData(qrRaw) {
    if (verifying) return;
    try {
        const parsed = parseQRData(qrRaw);

        if (!parsed.signature && !parsed.shortCode) {
            showResult('not-valuon');
            return;
        }

        // Delegate to unified verifyReceiptByHash, which manages loading states,
        // performs the verification request and renders the result.
        await verifyReceiptByHash(parsed.signature || '', {
            shortCode: parsed.shortCode || '',
            claimToken: parsed.claimToken || '',
        });
    } catch (err) {
        logError('verify:unexpected', err);
        showResult('error', window.t('internal_error'));
    }
}

let mediaStream = null;
let scanInterval = null;
let verifying = false;
let lastResultData = null;
let lastResultState = null;
const video = document.getElementById('scanner-video');
const canvas = document.getElementById('scanner-canvas');
const qrOverlay = document.getElementById('qr-overlay');
const qrOverlayCtx = qrOverlay?.getContext('2d');
const scanBtn = document.getElementById('verify-scan-btn');
const VERIFY_SESSION_SIG_KEY = 'valuon-verify-last-sig';
const copyBtn = document.getElementById('verify-copy-btn');
const copyLinkBtn = document.getElementById('verify-copy-link-btn');
const verifyDemoBar = document.getElementById('verify-demo-bar');
const verifyDemoSegBtns = Array.from(document.querySelectorAll('.verify-demo-seg-btn[data-demo-mode]'));
let activeDemoMode = null;

function buildDemoReceiptPayload(mode = 'active') {
    const normalized = (mode === 'refunded' || mode === 'partial') ? mode : 'active';
    const now = Date.now();
    const purchaseDateIso = new Date(now - 14 * 24 * 60 * 60 * 1000).toISOString();
    const refundedDateIso = new Date(now - 24 * 60 * 60 * 1000).toISOString();
    const isRefunded = normalized === 'refunded';
    const isPartial = normalized === 'partial';
    const fullReason = (typeof window.t === 'function' && window.t('demo_refund_reason') !== 'demo_refund_reason')
        ? window.t('demo_refund_reason')
        : 'Customer return — full refund issued to original payment method';
    const partialReason = (typeof window.t === 'function' && window.t('demo_partial_reason') !== 'demo_partial_reason')
        ? window.t('demo_partial_reason')
        : 'Partial return — MagSafe Cable refunded; MacBook Air warranty remains active';

    return {
        isDemo: true,
        demoMode: normalized,
        receipt: {
            receiptNumber: 100842,
            purchaseDate: purchaseDateIso,
            currency: 'GBP',
            grossTotal: 1597.00,
            netTotal: 1330.83,
            vatAmount: 266.17,
            status: 'verified',
            lifecycleStatus: isRefunded ? 'refunded' : (isPartial ? 'partially_refunded' : 'active'),
            statusChangedAt: (isRefunded || isPartial) ? refundedDateIso : null,
            statusReason: isRefunded ? fullReason : (isPartial ? partialReason : null),
            refundedAmount: isRefunded ? 1597.00 : (isPartial ? 99.00 : 0),
            posSerial: 'POS-LON-042',
            sigVersion: 2,
            sigFingerprint: 'demo·ed25519·9f4a…c21e',
            items: [
                {
                    item_name: 'MacBook Air M4',
                    qty: 1,
                    gross_total: 1249.00,
                    warranty_months: 24,
                    serial_number: 'C02YM4X9Q05D',
                    refunded_qty: isRefunded ? 1 : 0,
                },
                {
                    item_name: 'MagSafe Cable',
                    qty: 1,
                    gross_total: 99.00,
                    warranty_months: 12,
                    refunded_qty: (isRefunded || isPartial) ? 1 : 0,
                },
                {
                    item_name: 'AppleCare+',
                    qty: 1,
                    gross_total: 249.00,
                    warranty_months: 36,
                    item_kind: 'service',
                    refunded_qty: isRefunded ? 1 : 0,
                },
            ],
        },
        shop: {
            shopName: 'Regent Tech Store',
            taxId: 'GB394812045',
            address: '142 Regent St, London',
            country: 'United Kingdom',
            warrantyTerms: (typeof window.t === 'function' && window.t('demo_warranty_terms') !== 'demo_warranty_terms')
                ? window.t('demo_warranty_terms')
                : 'Covers manufacturing defects and hardware faults during the warranty period. Present this verified Valuon receipt at any store counter — no paper copy required.',
        },
    };
}

let demoSwitchTimer = null;

function openDemoReceipt(mode = 'active', { updateUrl = true } = {}) {
    const normalized = (mode === 'refunded' || mode === 'partial') ? mode : 'active';
    const wasAlreadyDemo = Boolean(activeDemoMode && activeDemoMode !== normalized);
    activeDemoMode = normalized;
    resetClaimState({ clearStorage: false });
    verifyTabsWrap?.classList.add('is-hidden');
    document.documentElement.classList.remove('verify-auto-hash');
    if (updateUrl) {
        try {
            const url = new URL(window.location.href);
            ['r', 'sig', 'seg', 'signature', 'hash', 'claim', 'c', 'autoclaim', 'open_dash'].forEach((k) => url.searchParams.delete(k));
            url.searchParams.set('demo', normalized);
            const nextPath = getCleanVerifyPath(url.pathname);
            window.history.replaceState(null, '', nextPath + url.search);
        } catch (_) { /* ignore */ }
    }
    const segWrap = document.getElementById('verify-demo-segmented');
    if (segWrap) segWrap.dataset.activeMode = normalized;
    showResult('success', buildDemoReceiptPayload(normalized));
    if (wasAlreadyDemo) {
        haptic('selection');
        const resEl = document.getElementById('verify-result');
        if (resEl) {
            if (demoSwitchTimer) {
                clearTimeout(demoSwitchTimer);
                demoSwitchTimer = null;
            }
            resEl.classList.add('is-demo-swapped');
            resEl.classList.remove('is-demo-switching');
            void resEl.offsetWidth;
            resEl.classList.add('is-demo-switching');
            demoSwitchTimer = setTimeout(() => {
                resEl.classList.remove('is-demo-switching');
                demoSwitchTimer = null;
            }, 280);
        }
    }
}

verifyDemoSegBtns.forEach((btn) => {
    btn.addEventListener('click', () => {
        const nextMode = btn.dataset.demoMode;
        if (!nextMode || nextMode === activeDemoMode) return;
        openDemoReceipt(nextMode, { updateUrl: true });
    });
});

document.getElementById('verify-try-demo-btn')?.addEventListener('click', () => {
    openDemoReceipt('active', { updateUrl: true });
});

// --- Recently Verified Receipts (local non-PII metadata, live re-check on click) ---
const RECENT_VERIFICATIONS_KEY = 'valuon_recent_verifications';
const MAX_RECENT_VERIFICATIONS = 5;
const recentSectionEl = document.getElementById('verify-recent-section');
const recentListEl = document.getElementById('verify-recent-list');
const recentClearBtn = document.getElementById('verify-recent-clear-btn');

function loadRecentVerifications() {
    try {
        const raw = localStorage.getItem(RECENT_VERIFICATIONS_KEY);
        if (!raw) return [];
        const parsed = JSON.parse(raw);
        if (!Array.isArray(parsed)) return [];
        return parsed.filter(item => item && (item.shortCode || item.sig)).slice(0, MAX_RECENT_VERIFICATIONS);
    } catch (_) {
        return [];
    }
}

function saveRecentVerification(entry) {
    const lookupKey = entry.shortCode || entry.sig;
    if (!lookupKey) return;
    try {
        const list = loadRecentVerifications().filter(item => (item.shortCode || item.sig) !== lookupKey);
        list.unshift({
            shortCode: entry.shortCode || '',
            sig: entry.shortCode ? '' : (entry.sig || ''),
            receiptNumber: String(entry.receiptNumber || '').slice(0, 64),
            storeName: String(entry.storeName || '').slice(0, 80),
            totalText: String(entry.totalText || '').slice(0, 32),
            lifecycleStatus: entry.lifecycleStatus || 'active',
            checkedAt: Date.now(),
        });
        localStorage.setItem(RECENT_VERIFICATIONS_KEY, JSON.stringify(list.slice(0, MAX_RECENT_VERIFICATIONS)));
    } catch (_) { /* ignore quota/private mode */ }
    renderRecentVerifications();
}

function renderRecentVerifications() {
    if (!recentSectionEl || !recentListEl) return;
    const list = loadRecentVerifications();
    if (list.length === 0) {
        recentSectionEl.classList.add('hidden');
        recentListEl.innerHTML = '';
        return;
    }
    recentSectionEl.classList.remove('hidden');
    recentListEl.innerHTML = '';
    for (const item of list) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'verify-recent-item';

        const left = document.createElement('span');
        left.className = 'verify-recent-item-left';

        const dot = document.createElement('span');
        dot.className = 'verify-recent-dot';
        dot.setAttribute('aria-hidden', 'true');
        if (item.lifecycleStatus === 'refunded' || item.lifecycleStatus === 'voided') {
            dot.classList.add('is-refunded');
        } else if (item.lifecycleStatus === 'partially_refunded') {
            dot.classList.add('is-partial');
        }

        const meta = document.createElement('span');
        meta.className = 'verify-recent-meta';

        const store = document.createElement('span');
        store.className = 'verify-recent-store';
        store.textContent = item.storeName || item.receiptNumber || item.shortCode;

        const sub = document.createElement('span');
        sub.className = 'verify-recent-sub';
        sub.textContent = [item.receiptNumber, item.totalText].filter(Boolean).join(' · ');

        meta.append(store);
        if (sub.textContent) meta.append(sub);
        left.append(dot, meta);

        const arrow = document.createElement('i');
        arrow.className = 'fa-solid fa-rotate-right verify-recent-arrow';
        arrow.setAttribute('aria-hidden', 'true');

        btn.append(left, arrow);
        btn.addEventListener('click', () => {
            verifyReceiptByHash(item.sig || '', { shortCode: item.shortCode || '' });
        });
        recentListEl.append(btn);
    }
}

recentClearBtn?.addEventListener('click', () => {
    try { localStorage.removeItem(RECENT_VERIFICATIONS_KEY); } catch (_) { /* ignore */ }
    renderRecentVerifications();
});

renderRecentVerifications();

let cameraStartSeq = 0;

async function startCamera() {
    if (typeof window.openTelegramQrScanner === 'function') {
        const opened = window.openTelegramQrScanner((scannedText) => {
            verifyReceiptFromQRData(scannedText);
        });
        if (opened) return;
    }
    const seq = ++cameraStartSeq;
    const decoderReady = loadQrDecoder();
    try {
        const stream = await navigator.mediaDevices.getUserMedia({
            video: { facingMode: 'environment', width: { ideal: 640 }, height: { ideal: 640 } }
        });
        if (seq !== cameraStartSeq) {
            stream.getTracks().forEach(t => t.stop());
            return;
        }
        mediaStream = stream;
        video.srcObject = mediaStream;
        await video.play();
        await decoderReady;
        if (seq !== cameraStartSeq) {
            stopCamera();
            return;
        }
        scanArea?.classList.add('active');
        scanBtn.innerHTML = '<i class="fa-solid fa-stop"></i> ' + window.t('scan_btn_stop');
        scanBtn.classList.remove('btn-primary');
        scanBtn.classList.add('btn-outline');
        resultBlockWrapper?.classList.remove('active');
        updateVerifyCta(false);
        startScanLoop();
    } catch (err) {
        if (seq !== cameraStartSeq) return;
        logError('verify:camera', err);
        const isPermissionDenied = err?.name === 'NotAllowedError' || err?.name === 'PermissionDeniedError';
        if (isPermissionDenied) {
            const deniedMsg = window.t?.('toast_camera_denied');
            window.showToast?.(
                (deniedMsg && deniedMsg !== 'toast_camera_denied')
                    ? deniedMsg
                    : 'Camera permission denied. Allow access in browser settings or upload a photo.',
                'warning'
            );
            return;
        }
        const unavailMsg = window.t?.('toast_camera_unavailable');
        window.showToast?.(
            (unavailMsg && unavailMsg !== 'toast_camera_unavailable')
                ? unavailMsg
                : 'Camera unavailable — choose a photo instead',
            'warning'
        );
        scanFileInput?.click();
    }
}


function stopCamera() {
    cameraStartSeq++;
    if (scanInterval) {
        clearInterval(scanInterval);
        scanInterval = null;
    }
    if (qrOverlayCtx) qrOverlayCtx.clearRect(0, 0, qrOverlay.width, qrOverlay.height);
    if (mediaStream) {
        mediaStream.getTracks().forEach(t => t.stop());
        mediaStream = null;
    }
    video.srcObject = null;
    scanArea?.classList.remove('active');
    scanBtn.innerHTML = '<i class="fa-solid fa-camera"></i> ' + window.t('scan_btn_open');
    scanBtn.classList.remove('btn-outline');
    scanBtn.classList.add('btn-primary');
}

function startScanLoop() {
    if (!mediaStream) return;
    if (!window.jsQR && typeof window.BarcodeDetector !== 'function') {
        console.warn('[verify] QR decoder not loaded, cannot start scan loop');
        stopCamera();
        const qrErrMsg = window.t?.('toast_qr_scanner_load_failed');
        window.showToast?.(
            (qrErrMsg && qrErrMsg !== 'toast_qr_scanner_load_failed')
                ? qrErrMsg
                : 'QR scanner failed to load. Please refresh the page.',
            'error'
        );
        return;
    }
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    let isDecodingFrame = false;

    scanInterval = setInterval(async () => {
        if (!mediaStream || video.readyState < 2 || document.hidden) {
            if (!mediaStream) {
                clearInterval(scanInterval);
                scanInterval = null;
            }
            return;
        }

        const w = video.videoWidth;
        const h = video.videoHeight;
        if (!w || !h) return;

        const maxSize = 720;
        let sw = w;
        let sh = h;
        if (sw > maxSize || sh > maxSize) {
            const scale = maxSize / Math.max(sw, sh);
            sw = Math.round(sw * scale);
            sh = Math.round(sh * scale);
        }

        if (isDecodingFrame) return;
        isDecodingFrame = true;

        canvas.width = sw;
        canvas.height = sh;
        ctx.drawImage(video, 0, 0, sw, sh);

        let code = null;
        try {
            code = await detectQrFromCanvas(canvas, ctx);
        } finally {
            isDecodingFrame = false;
        }

        if (code && scanInterval) {
            clearInterval(scanInterval);
            scanInterval = null;

            if (qrOverlayCtx && code.location) {
                qrOverlay.width = sw;
                qrOverlay.height = sh;
                const loc = code.location;
                const targetPts = [
                    loc.topLeftCorner,
                    loc.topRightCorner,
                    loc.bottomRightCorner,
                    loc.bottomLeftCorner,
                ];
                const reduced = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
                const cx = (targetPts[0].x + targetPts[1].x + targetPts[2].x + targetPts[3].x) / 4;
                const cy = (targetPts[0].y + targetPts[1].y + targetPts[2].y + targetPts[3].y) / 4;
                // Start expanded outward from the QR center and spring-snap onto the 4 exact corners
                const startPts = targetPts.map((p) => ({
                    x: cx + (p.x - cx) * 1.48,
                    y: cy + (p.y - cy) * 1.48,
                }));

                const drawMagneticFrame = (t) => {
                    // Elastic easeOutBack for crisp magnetic iPhone-camera lock
                    const c1 = 1.70158;
                    const c3 = c1 + 1;
                    const eased = t >= 1 ? 1 : 1 + c3 * Math.pow(t - 1, 3) + c1 * Math.pow(t - 1, 2);
                    const pts = targetPts.map((tp, i) => ({
                        x: startPts[i].x + (tp.x - startPts[i].x) * eased,
                        y: startPts[i].y + (tp.y - startPts[i].y) * eased,
                    }));

                    qrOverlayCtx.clearRect(0, 0, sw, sh);

                    // Soft emerald lock wash inside QR bounds
                    const fillAlpha = Math.min(0.22, t * 0.24);
                    qrOverlayCtx.fillStyle = `rgba(16, 185, 129, ${fillAlpha.toFixed(3)})`;
                    qrOverlayCtx.beginPath();
                    qrOverlayCtx.moveTo(pts[0].x, pts[0].y);
                    qrOverlayCtx.lineTo(pts[1].x, pts[1].y);
                    qrOverlayCtx.lineTo(pts[2].x, pts[2].y);
                    qrOverlayCtx.lineTo(pts[3].x, pts[3].y);
                    qrOverlayCtx.closePath();
                    qrOverlayCtx.fill();

                    // 4 crisp iPhone-style rounded corner brackets
                    qrOverlayCtx.save();
                    qrOverlayCtx.strokeStyle = '#10b981';
                    qrOverlayCtx.lineWidth = Math.max(4, Math.round(Math.min(sw, sh) * 0.011));
                    qrOverlayCtx.lineCap = 'round';
                    qrOverlayCtx.lineJoin = 'round';
                    qrOverlayCtx.shadowColor = 'rgba(16, 185, 129, 0.85)';
                    qrOverlayCtx.shadowBlur = 14 * Math.min(1, t * 1.3);

                    for (let i = 0; i < 4; i++) {
                        const prev = pts[(i + 3) % 4];
                        const cur = pts[i];
                        const next = pts[(i + 1) % 4];
                        const leg = 0.26;
                        const p1 = { x: cur.x + (prev.x - cur.x) * leg, y: cur.y + (prev.y - cur.y) * leg };
                        const p2 = { x: cur.x + (next.x - cur.x) * leg, y: cur.y + (next.y - cur.y) * leg };
                        qrOverlayCtx.beginPath();
                        qrOverlayCtx.moveTo(p1.x, p1.y);
                        qrOverlayCtx.lineTo(cur.x, cur.y);
                        qrOverlayCtx.lineTo(p2.x, p2.y);
                        qrOverlayCtx.stroke();
                    }
                    qrOverlayCtx.restore();
                };

                if (reduced) {
                    drawMagneticFrame(1);
                } else {
                    const startTs = performance.now();
                    const dur = 260;
                    const tick = (now) => {
                        const t = Math.min(1, (now - startTs) / dur);
                        drawMagneticFrame(t);
                        if (t < 1 && mediaStream) requestAnimationFrame(tick);
                    };
                    requestAnimationFrame(tick);
                }
            }

            navigator.vibrate?.(100);

            if (scanHint) setScanLoader([
                window.t('scanning'),
                window.t('checking_sig'),
                window.t('forming_result')
            ]);

            setTimeout(() => {
                stopCamera();
                verifyReceiptFromQRData(code.data).catch(err => {
                    logError('verify:scanLoop', err);
                });
            }, 350);
        }
    }, 250);
}

scanArea?.addEventListener('click', () => {
    if (!mediaStream && !resultBlockWrapper?.classList.contains('active')) {
        startCamera();
    }
});

uploadZone?.addEventListener('click', () => {
    if (!uploadZone.classList.contains('has-file')) {
        fileInput?.click();
    }
});

if (uploadZone) {
    let dragCounter = 0;

    uploadZone.addEventListener('dragenter', () => {
        dragCounter++;
    });

    uploadZone.addEventListener('dragover', (e) => {
        e.preventDefault();
        e.stopPropagation();
        uploadZone.classList.add('drag-over');
    });

    uploadZone.addEventListener('dragleave', (e) => {
        e.preventDefault();
        e.stopPropagation();
        dragCounter = Math.max(0, dragCounter - 1);
        if (dragCounter === 0) {
            uploadZone.classList.remove('drag-over');
        }
    });

    uploadZone.addEventListener('drop', async (e) => {
        e.preventDefault();
        e.stopPropagation();
        uploadZone.classList.remove('drag-over');
        dragCounter = 0;

        const files = e.dataTransfer?.files;
        if (!files?.length) return;
        handleDroppedVerifyFile(files[0]);
    });
}

function handleDroppedVerifyFile(file) {
    if (!file || !fileInput) return;
    if (!isAllowedUploadFile(file)) {
        window.showToast(window.t('file_type_not_supported') || 'Unsupported file type. Please upload an image or PDF.', 'error');
        return;
    }
    if (file.size > 10 * 1024 * 1024) {
        window.showToast(window.t('file_too_big'), 'error');
        return;
    }

    const uploadTabBtn = document.querySelector('.verify-tab[data-tab="upload"]');
    if (uploadTabBtn && !uploadTabBtn.classList.contains('active')) {
        uploadTabBtn.click();
    }

    const dt = new DataTransfer();
    dt.items.add(file);
    fileInput.files = dt.files;
    fileInput.dispatchEvent(new Event('change'));
}

attachWindowFileDrop({
    icon: 'fa-solid fa-shield-halved',
    getText: () => ({
        title: window.t?.('window_drop_title') || 'Drop receipt to verify authenticity',
        subtitle: window.t?.('window_drop_subtitle') || 'JPG, PNG, WebP, or PDF — up to 10 MB',
    }),
    shouldHandle: () => Boolean(fileInput),
    onDropFiles: (files) => {
        if (files?.[0]) handleDroppedVerifyFile(files[0]);
    },
});

previewRemoveBtn?.addEventListener('click', (e) => {
    e.stopPropagation();
    filePreviewSeq++;
    fileInput.value = '';
    uploadPreview?.classList.remove('active', 'is-loading', 'is-loaded');
    revokePreviewObjectUrl();
    if (previewImg) {
        previewImg.onload = null;
        previewImg.onerror = null;
        previewImg.removeAttribute('src');
    }
    uploadZone?.classList.remove('has-file');
});

function updatePreviewRemoveLabel() {
    if (!previewRemoveBtn) return;
    previewRemoveBtn.setAttribute('aria-label', window.t('preview_remove'));
    previewRemoveBtn.setAttribute('title', window.t('preview_remove'));
}
updatePreviewRemoveLabel();

scanBtn?.addEventListener('click', () => {
    if (mediaStream) {
        stopCamera();
    } else if (!resultBlockWrapper?.classList.contains('active')) {
        startCamera();
    }
});

copyBtn?.addEventListener('click', async () => {
    if (!lastResultData) return;
    const lines = [
        window.t('detail_receipt_number') + ': ' + lastResultData.receiptNumber,
    ];
    if (lastResultData.lifecycleStatus !== 'active' && lastResultData.lifecycleLabel) {
        lines.push(window.t('detail_lifecycle_status') + ': ' + lastResultData.lifecycleLabel);
    }
    if (lastResultData.lifecycleStatus !== 'active' && lastResultData.statusReason) {
        lines.push(window.t('detail_reason') + ': ' + lastResultData.statusReason);
    }
    if (lastResultData.registerSerial) {
        lines.push(window.t('detail_register') + ': ' + lastResultData.registerSerial);
    }
    lines.push(
        window.t('detail_date') + ': ' + lastResultData.date,
        window.t('detail_amount') + ': ' + lastResultData.amount
    );
    if (lastResultData.refundedFormatted && (lastResultData.lifecycleStatus === 'partially_refunded' || lastResultData.lifecycleStatus === 'refunded')) {
        lines.push(window.t('detail_refunded') + ': ' + lastResultData.refundedFormatted);
    }
    lines.push(
        window.t('detail_store') + ': ' + lastResultData.store,
        window.t('detail_status') + ': ' + lastResultData.sellerStatus
    );
    if (Array.isArray(lastResultData.items) && lastResultData.items.length > 0) {
        const warrantySuffix = window.t('items_warranty_suffix');
        const warrantyDaysSuffix = window.t('items_warranty_days_suffix');
        lines.push(window.t('detail_items') + ':');
        lastResultData.items.forEach((it) => {
            const name = it.name || it.item_name || '—';
            const qty = Math.max(1, parseInt(it.qty, 10) || 1);
            const wd = parseInt(it.warrantyDays ?? it.warranty_days, 10) || 0;
            const wm = parseInt(it.warrantyMonths ?? it.warranty_months, 10) || 0;
            const wText = wd > 0 ? `(${wd} ${warrantyDaysSuffix})` : (wm > 0 ? `(${wm} ${warrantySuffix})` : null);
            const parts = [`- ${name}`, qty > 1 ? `×${qty}` : null, wText].filter(Boolean);
            lines.push(parts.join(' '));
        });
    }
    const text = lines.join('\n');
    try {
        await copyTextToClipboard(text);
        morphCopyButton(copyBtn, 2000);
        const span = copyBtn.querySelector('span') || copyBtn;
        if (!copyBtn.dataset.origLabel) copyBtn.dataset.origLabel = span.textContent;
        if (copyBtn._copyTimer) clearTimeout(copyBtn._copyTimer);
        span.textContent = window.t('copied');
        copyBtn.classList.add('copied');
        copyBtn._copyTimer = setTimeout(() => {
            span.textContent = window.t('copy_btn') || copyBtn.dataset.origLabel || '';
            copyBtn.classList.remove('copied');
            delete copyBtn.dataset.origLabel;
            copyBtn._copyTimer = null;
        }, 2000);
    } catch (err) {
        logError('verify:copy', err);
    }
});

copyLinkBtn?.addEventListener('click', async () => {
    if (!activeDemoMode && !lastVerifiedSig && !lastVerifiedShortCode) return;
    const isLocal = window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1';
    const shareUrl = activeDemoMode
        ? `${window.location.origin}/verify?demo=${encodeURIComponent(activeDemoMode)}`
        : (lastVerifiedShortCode
            ? (isLocal
                ? `${window.location.origin}/verify.html?r=${encodeURIComponent(lastVerifiedShortCode)}`
                : `${window.location.origin}/r/${encodeURIComponent(lastVerifiedShortCode)}`)
            : `${window.location.origin}/verify#sig=${encodeURIComponent(lastVerifiedSig)}`);
    try {
        await copyTextToClipboard(shareUrl);
        morphCopyButton(copyLinkBtn, 2000);
        const span = copyLinkBtn.querySelector('span') || copyLinkBtn;
        if (!copyLinkBtn.dataset.origLabel) copyLinkBtn.dataset.origLabel = window.t('copy_link_btn') || span.textContent;
        if (copyLinkBtn._copyTimer) clearTimeout(copyLinkBtn._copyTimer);
        span.textContent = window.t('copied');
        copyLinkBtn.classList.add('copied');
        copyLinkBtn._copyTimer = setTimeout(() => {
            span.textContent = window.t('copy_link_btn') || copyLinkBtn.dataset.origLabel || '';
            copyLinkBtn.classList.remove('copied');
            delete copyLinkBtn.dataset.origLabel;
            copyLinkBtn._copyTimer = null;
        }, 2000);
    } catch (err) {
        logError('verify:copyLink', err);
    }
});

scanFileInput?.addEventListener('change', async () => {
    const file = scanFileInput.files?.[0];
    if (!file) return;

    if (file.size > 10 * 1024 * 1024) {
        window.showToast(window.t('file_too_big'), 'error');
        scanFileInput.value = '';
        return;
    }

    scanArea?.classList.add('has-qr');
    const icon = scanArea?.querySelector('.scanner-content i');
    if (icon) icon.className = 'fa-solid fa-circle-notch fa-spin';
    if (scanHint) setScanLoader([
        window.t('decoding'),
        window.t('scanning'),
        window.t('checking_sig'),
        window.t('forming_result')
    ]);

    try {
        const qrData = await decodeQR(file);

        if (!qrData) {
            if (icon) icon.className = 'fa-solid fa-circle-xmark';
            if (scanHint) {
                clearScanLoader();
                scanHint.textContent = window.t('qr_not_found_text');
            }
            showResult('no-qr');
            return;
        }

        if (icon) icon.className = 'fa-solid fa-check-circle';
        if (scanHint) setScanLoader([
            window.t('scanning'),
            window.t('checking_sig'),
            window.t('forming_result')
        ]);
        navigator.vibrate?.(100);
        await verifyReceiptFromQRData(qrData);
    } catch (err) {
        logError('verify:scan', err);
        showResult('error', window.t('scan_error'));
    } finally {
        if (scanFileInput) scanFileInput.value = '';
    }
});

let filePreviewSeq = 0;

fileInput?.addEventListener('change', async () => {
    const seq = ++filePreviewSeq;
    const file = fileInput.files?.[0];
    if (!file) return;

    if (!isAllowedUploadFile(file)) {
        window.showToast(window.t('file_type_not_supported'), 'error');
        fileInput.value = '';
        return;
    }

    if (file.size > 10 * 1024 * 1024) {
        window.showToast(window.t('file_too_big'), 'error');
        fileInput.value = '';
        return;
    }

    const isPdf = isPdfFile(file);
    uploadZone?.classList.add('has-file');
    revokePreviewObjectUrl();
    if (previewImg) {
        previewImg.onload = null;
        previewImg.onerror = null;
        previewImg.removeAttribute('src');
        previewImg.style.display = '';
    }
    if (previewLoadingText) {
        const loadingKey = isPdf ? 'preview_loading_pdf' : 'preview_loading_photo';
        const fallback = isPdf ? 'Loading PDF...' : 'Loading photo...';
        const translated = typeof window.t === 'function' ? window.t(loadingKey) : '';
        previewLoadingText.setAttribute('data-i18n', loadingKey);
        previewLoadingText.textContent = (translated && translated !== loadingKey) ? translated : fallback;
    }
    uploadPreview?.classList.remove('is-loaded');
    uploadPreview?.classList.add('active', 'is-loading');

    const revealPreviewSrc = (src) => {
        if (!previewImg || seq !== filePreviewSeq) return;
        const finishLoad = () => {
            if (seq !== filePreviewSeq) return;
            uploadPreview?.classList.remove('is-loading');
            uploadPreview?.classList.add('is-loaded');
        };
        previewImg.onload = finishLoad;
        previewImg.onerror = () => {
            if (seq !== filePreviewSeq) return;
            uploadPreview?.classList.remove('is-loading');
            previewImg.style.display = 'none';
        };
        previewImg.src = src;
        if (previewImg.complete && previewImg.naturalWidth > 0) {
            finishLoad();
        }
    };

    if (isPdf) {
        let pdf = null;
        try {
            const pdfjsLib = await ensurePdfJsLoaded();
            if (seq !== filePreviewSeq) return;
            const buf = await file.arrayBuffer();
            if (seq !== filePreviewSeq) return;
            pdf = await pdfjsLib.getDocument({ data: buf }).promise;
            if (seq !== filePreviewSeq) return;
            const page = await pdf.getPage(1);
            if (seq !== filePreviewSeq) return;
            const vp = page.getViewport({ scale: 1.5 });
            const c = document.createElement('canvas');
            c.width = vp.width;
            c.height = vp.height;
            const ctx = c.getContext('2d');
            await page.render({ canvasContext: ctx, viewport: vp }).promise;
            if (seq !== filePreviewSeq) return;
            revealPreviewSrc(c.toDataURL());
        } catch (e) {
            if (seq !== filePreviewSeq) return;
            logError('verify:pdfPreview', e);
            uploadPreview?.classList.remove('is-loading', 'is-loaded');
            previewImg.removeAttribute('src');
            previewImg.style.display = 'none';
        } finally {
            if (pdf) {
                try { await pdf.destroy(); } catch (_) { /* ignore */ }
            }
        }
    } else {
        activePreviewObjectUrl = URL.createObjectURL(file);
        revealPreviewSrc(activePreviewObjectUrl);
    }
});

async function verifyUploadedFile(file) {
    if (!file) return;
    const btn = document.getElementById('verify-upload-btn');
    pendingRetryFile = null;
    showLoading(btn, true);

    try {
        const qrData = await decodeQR(file);

        if (!qrData) {
            showResult('no-qr');
            return;
        }

        await verifyReceiptFromQRData(qrData);
    } catch (err) {
        logError('verify:upload', err);
        if (err?.code === 'PDF_LIB_LOAD_FAILED') {
            pendingRetryFile = file;
            showResult('error', window.t('pdf_lib_load_error'), { retryable: true, errorKey: 'pdf_lib_load_error' });
        } else {
            showResult('error', window.t('file_error'));
        }
    } finally {
        showLoading(btn, false);
    }
}

document.getElementById('verify-upload-btn')?.addEventListener('click', async () => {
    const file = fileInput?.files?.[0];
    if (!file) {
        fileInput?.click();
        return;
    }
    await verifyUploadedFile(file);
});

const codeInput = document.getElementById('verify-code-input');
const codeVerifyBtn = document.getElementById('verify-code-btn');
const codePasteBtn = document.getElementById('verify-code-paste-btn');

const submitManualCode = async () => {
    const rawVal = String(codeInput?.value || '').trim();
    if (!rawVal) {
        window.showToast?.(window.t('code_empty_err'), 'warning');
        codeInput?.focus();
        return;
    }
    showLoading(codeVerifyBtn, true);
    try {
        await verifyReceiptFromQRData(rawVal);
    } finally {
        showLoading(codeVerifyBtn, false);
    }
};

codeVerifyBtn?.addEventListener('click', submitManualCode);
codeInput?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
        e.preventDefault();
        submitManualCode();
    }
});
codePasteBtn?.addEventListener('click', async () => {
    if (!navigator.clipboard || typeof navigator.clipboard.readText !== 'function') {
        codeInput?.focus();
        return;
    }
    try {
        const text = (await navigator.clipboard.readText() || '').trim();
        if (text && codeInput) {
            codeInput.value = text;
            haptic(8);
            setTimeout(() => submitManualCode(), 80);
        }
    } catch (_) {
        codeInput?.focus();
    }
});

window.addEventListener('verify-lang-changed', () => {
    // i18n.js emits this event after translating the page. Only refresh dynamic content.
    updatePreviewRemoveLabel();
    verifyTabsIndicator.update(true);
    if (hashLoadingBlock?.classList.contains('active') && hashLoadingLoader && typeof RotatingTextLoader !== 'undefined') {
        if (hashLoadingLoader._rotatingLoader) hashLoadingLoader._rotatingLoader.destroy();
        hashLoader = new RotatingTextLoader(hashLoadingLoader, [
            window.t('checking_sig'),
            window.t('forming_result'),
        ], { interval: 900 });
    }
    if (scanBtn) {
        scanBtn.innerHTML = mediaStream
            ? '<i class="fa-solid fa-stop"></i> ' + window.t('scan_btn_stop')
            : '<i class="fa-solid fa-camera"></i> ' + window.t('scan_btn_open');
    }
    if (lastResultState && resultBlockWrapper?.classList.contains('active')) {
        const rerenderPayload = activeDemoMode
            ? buildDemoReceiptPayload(activeDemoMode)
            : lastResultState.raw;
        showResult(lastResultState.status, rerenderPayload, {
            isRerender: true,
            retryable: Boolean(lastResultState.retryable),
            errorKey: lastResultState.errorKey || '',
        });
    }
    if (copyBtn && lastResultData) {
        copyBtn.style.display = '';
        const span = copyBtn.querySelector('span');
        if (span) span.textContent = window.t('copy_btn');
    }
    if (copyLinkBtn && (activeDemoMode || lastVerifiedSig || lastVerifiedShortCode)) {
        copyLinkBtn.style.display = '';
        const span = copyLinkBtn.querySelector('span');
        if (span) span.textContent = window.t('copy_link_btn');
    }
});

document.addEventListener('visibilitychange', () => {
    if (document.hidden) stopCamera();
});

const backBtn = document.getElementById('verify-back-btn');
if (backBtn) {
    const allowedRoots = new Set(['/dashboard', '/business', '/receipts', '/repair-shops', '/index', '/']);
    const resolveSafeBackPath = (rawUrl) => {
        try {
            const parsed = new URL(rawUrl, window.location.origin);
            if (parsed.origin !== window.location.origin) return null;
            const trimmed = parsed.pathname.replace(/\/+$/, '') || '/';
            const langMatch = trimmed.match(/^\/(et|de|fr|es|ru)(\/.*)?$/i);
            const langPrefix = langMatch ? `/${langMatch[1].toLowerCase()}` : '';
            const unprefixed = langMatch ? (langMatch[2] || '/') : trimmed;
            const canonical = unprefixed === '/' ? '/' : unprefixed.replace(/\.html$/i, '');
            if (!allowedRoots.has(canonical)) return null;
            if (canonical === '/' || canonical === '/index') {
                return langPrefix ? `${langPrefix}/` : '/';
            }
            return `${langPrefix}${canonical}`;
        } catch (_) {
            return null;
        }
    };

    const params = new URLSearchParams(window.location.search);
    const fromParam = params.get('from');
    const safePath = fromParam
        ? resolveSafeBackPath(fromParam)
        : (document.referrer ? resolveSafeBackPath(document.referrer) : null);

    if (safePath) {
        backBtn.href = safePath;
    } else {
        const backLabelEl = backBtn.querySelector('[data-i18n]');
        if (backLabelEl) {
            backLabelEl.setAttribute('data-i18n', 'back_home');
            const applyHomeLabel = () => {
                const trHome = typeof window.t === 'function' ? window.t('back_home') : '';
                if (trHome && trHome !== 'back_home') {
                    backLabelEl.textContent = trHome;
                }
            };
            applyHomeLabel();
            window.i18n?.ready?.then(applyHomeLabel).catch(() => {});
        }
    }
}

// Auto-verify receipt when opened via quick action link (/r/<code> or #sig=<fiscal_hash>)
async function verifyReceiptByHash(fiscalHash, opts = {}) {
    const cleanSig = String(fiscalHash || '').trim();
    const cleanShort = String(opts.shortCode || '').trim();
    if ((!cleanSig && !cleanShort) || verifying) return;
    lastVerifiedSig = cleanSig;
    lastVerifiedShortCode = cleanShort;
    pendingRetryTarget = null;
    if (retryRequestBtn) retryRequestBtn.style.display = 'none';
    try {
        if (cleanShort) sessionStorage.setItem(VERIFY_SESSION_SHORT_KEY, cleanShort);
        else sessionStorage.removeItem(VERIFY_SESSION_SHORT_KEY);
        if (cleanSig) sessionStorage.setItem(VERIFY_SESSION_SIG_KEY, cleanSig);
        else sessionStorage.removeItem(VERIFY_SESSION_SIG_KEY);
    } catch (_) { /* ignore */ }
    const claimScopeKey = cleanShort || cleanSig;
    if (typeof opts.claimToken === 'string' && opts.claimToken.trim()) {
        pendingClaimToken = opts.claimToken.trim();
        try {
            sessionStorage.setItem(VERIFY_SESSION_CLAIM_KEY, JSON.stringify({
                sig: claimScopeKey,
                token: pendingClaimToken
            }));
        } catch (_) { /* ignore */ }
    }
    resetClaimState({ clearStorage: false });
    verifying = true;
    setHashLoading(true);
    let verifyTimeoutId = null;
    try {
        await refreshAuthState();
        const reqBody = cleanSig ? { fiscal_hash: cleanSig } : { short_code: cleanShort };
        if (pendingClaimToken) reqBody.claim_token = pendingClaimToken;
        const headers = { 'Content-Type': 'application/json' };
        if (currentAccessToken) {
            headers['Authorization'] = `Bearer ${currentAccessToken}`;
        }
        const controller = new AbortController();
        verifyTimeoutId = setTimeout(() => controller.abort(), 10000);
        const resp = await fetch(`${SUPABASE_URL}/functions/v1/verify-receipt`, {
            method: 'POST',
            headers,
            body: JSON.stringify(reqBody),
            signal: controller.signal,
        });
        if (!resp.ok) {
            const errData = await resp.json().catch(() => null);
            if (errData?.error === 'not_found') {
                showResult('not-found');
                return;
            }
            if (errData?.error === 'rate_limited' || resp.status === 429) {
                showResult('error', window.t('rate_limited'), { retryable: true, errorKey: 'rate_limited' });
                return;
            }
            if (errData?.error === 'shop_key_missing') {
                showResult('error', window.t('shop_not_found'), { errorKey: 'shop_not_found' });
                return;
            }
            const isTransientHttp = resp.status === 408 || resp.status === 429 || resp.status >= 500;
            showResult('error', window.t('rpc_error') + ': HTTP ' + resp.status, { retryable: isTransientHttp });
            return;
        }
        const data = await resp.json();
        clearTimeout(verifyTimeoutId);
        verifyTimeoutId = null;
        if (data?.error === 'not_found') {
            showResult('not-found');
            return;
        }
        if (data?.error === 'rate_limited') {
            showResult('error', window.t('rate_limited'), { retryable: true, errorKey: 'rate_limited' });
            return;
        }
        if (data?.error === 'shop_key_missing') {
            showResult('error', window.t('shop_not_found'), { errorKey: 'shop_not_found' });
            return;
        }
        if (data?.error === 'invalid_fiscal_hash') {
            showResult('not-valuon');
            return;
        }
        if (['rate_limit_unavailable', 'internal_error'].includes(data?.error)) {
            showResult('error', window.t('internal_error'), { retryable: true, errorKey: 'internal_error' });
            return;
        }
        if (['no_line_items', 'unsupported_sig_version', 'verification_failed'].includes(data?.error)) {
            showResult('error', window.t('internal_error'), { errorKey: 'internal_error' });
            return;
        }
        if (!data?.valid) {
            showResult('invalid');
            return;
        }
        lastIsOwner = Boolean(data.isOwner);
        lastIsShopOwner = Boolean(data.isShopOwner && data.ownerReceiptId);
        lastOwnerReceiptId = lastIsShopOwner ? String(data.ownerReceiptId) : '';
        lastOwnerReceiptNum = data.receipt?.receiptNumber ? String(data.receipt.receiptNumber) : '';
        lastClaimable = Boolean(data.claimable);
        lastAlreadyClaimed = Boolean(data.alreadyClaimed);
        if (!lastClaimable && pendingClaimToken) {
            pendingClaimToken = '';
            pendingAutoClaim = false;
            try { sessionStorage.removeItem(VERIFY_SESSION_CLAIM_KEY); } catch (_) { /* ignore */ }
        }
        showResult('success', {
            receipt: data.receipt,
            shop: data.shop || {},
        });
        restorePendingMagicEmail();
    } catch (err) {
        logError('verify:autoHash', err);
        const isOffline = typeof navigator !== 'undefined' && navigator.onLine === false;
        const isNetworkErr = isOffline
            || err?.name === 'TypeError'
            || err?.name === 'AbortError'
            || /network|fetch|load failed|failed to fetch/i.test(String(err?.message || ''));
        const errKey = isOffline ? 'offline_error' : (isNetworkErr ? 'network_error' : 'internal_error');
        showResult('error', window.t(errKey), { retryable: true, errorKey: errKey });
    } finally {
        if (verifyTimeoutId) clearTimeout(verifyTimeoutId);
        setHashLoading(false);
        verifying = false;
    }
}

(() => {
    const rawPath = window.location.pathname || '';
    const pathShortMatch = rawPath.match(SHORT_LINK_PATH_RE);
    const pathShort = pathShortMatch ? pathShortMatch[2].trim() : '';

    const rawSearch = window.location.search || '';
    const queryShortMatch = rawSearch.match(/[?&]r=([A-Za-z0-9]{8,20})(?:&|$)/i);
    const queryShort = queryShortMatch ? queryShortMatch[1].trim() : '';

    const queryMatch = rawSearch.match(/[?&](?:sig|seg|signature|hash)=([^&#]+)/i);
    const querySig = queryMatch ? safeDecode(queryMatch[1]).trim() : null;
    const queryClaimMatch = rawSearch.match(/[?&](?:claim|c)=([A-Za-z0-9_-]{16,128})/i);
    const queryClaim = queryClaimMatch ? safeDecode(queryClaimMatch[1]).trim() : '';
    const queryAutoClaim = /[?&]autoclaim=1(?:&|$)/i.test(rawSearch);
    const queryOpenDash = /[?&]open_dash=1(?:&|$)/i.test(rawSearch);

    const rawHash = window.location.hash || '';
    const hashMatch = rawHash.match(/#(?:[^&]*&)?(?:sig|seg|signature|hash)=([^&#]+)/i);
    const hashSig = hashMatch ? safeDecode(hashMatch[1]).trim() : null;
    const hashClaimMatch = rawHash.match(/#(?:[^&]*&)?(?:claim|c)=([A-Za-z0-9_-]{16,128})/i);
    const hashClaim = hashClaimMatch ? safeDecode(hashClaimMatch[1]).trim() : '';
    const hashAutoClaim = /#(?:[^&]*&)?autoclaim=1(?:&|$)/i.test(rawHash);

    const urlShort = pathShort || queryShort;
    const urlSig = querySig || hashSig;
    const urlClaim = queryClaim || hashClaim;
    const autoClaim = queryAutoClaim || hashAutoClaim;
    const queryDemoMatch = rawSearch.match(/[?&]demo=(active|partial|refunded)(?:&|$)/i);
    const urlDemo = queryDemoMatch ? queryDemoMatch[1].toLowerCase() : '';

    if (!urlSig && !urlShort && urlDemo) {
        (async () => {
            try { await window.i18n?.ready; } catch (_) { /* ignore */ }
            openDemoReceipt(urlDemo, { updateUrl: false });
        })();
        return;
    }

    // Only restore from sessionStorage when returning from an active auto-claim login redirect;
    // plain visits to /verify should stay on the scanner/input view (recent 5 receipts are shown below).
    let savedSig = null;
    let savedShort = null;
    if (!urlSig && !urlShort) {
        try {
            const rawSavedClaim = sessionStorage.getItem(VERIFY_SESSION_CLAIM_KEY);
            const parsedSavedClaim = rawSavedClaim ? JSON.parse(rawSavedClaim) : null;
            if (parsedSavedClaim?.autoClaim && typeof parsedSavedClaim?.token === 'string') {
                savedShort = (sessionStorage.getItem(VERIFY_SESSION_SHORT_KEY) || '').trim() || null;
                savedSig = (sessionStorage.getItem(VERIFY_SESSION_SIG_KEY) || '').trim() || null;
            }
        } catch (_) { /* ignore */ }
    }

    const shortCode = urlShort || savedShort || '';
    const sig = urlSig || (!shortCode ? savedSig : null);

    if (!sig && !shortCode) {
        document.documentElement.classList.remove('verify-auto-hash');
        return;
    }

    const claimScopeKey = shortCode || sig;
    let resolvedClaim = urlClaim;
    let resolvedAutoClaim = autoClaim;
    let resolvedOpenDash = queryOpenDash;
    if (!resolvedClaim) {
        try {
            const rawSaved = sessionStorage.getItem(VERIFY_SESSION_CLAIM_KEY);
            if (rawSaved) {
                const parsedSaved = JSON.parse(rawSaved);
                if (parsedSaved?.sig === claimScopeKey && typeof parsedSaved?.token === 'string') {
                    resolvedClaim = parsedSaved.token;
                    if (!resolvedAutoClaim && parsedSaved.autoClaim) resolvedAutoClaim = true;
                    if (!resolvedOpenDash && parsedSaved.openDash) resolvedOpenDash = true;
                }
            }
        } catch (_) { /* ignore */ }
    }
    if (resolvedClaim) {
        pendingClaimToken = resolvedClaim;
        pendingAutoClaim = resolvedAutoClaim;
        pendingOpenDashAfterClaim = resolvedOpenDash;
        try {
            sessionStorage.setItem(VERIFY_SESSION_CLAIM_KEY, JSON.stringify({
                sig: claimScopeKey,
                token: resolvedClaim,
                autoClaim: Boolean(resolvedAutoClaim),
                openDash: Boolean(resolvedOpenDash),
            }));
        } catch (_) { /* ignore */ }
    }

    try {
        if (shortCode) sessionStorage.setItem(VERIFY_SESSION_SHORT_KEY, shortCode);
        else sessionStorage.removeItem(VERIFY_SESSION_SHORT_KEY);
        if (sig) sessionStorage.setItem(VERIFY_SESSION_SIG_KEY, sig);
        else sessionStorage.removeItem(VERIFY_SESSION_SIG_KEY);
    } catch (_) { /* ignore */ }

    const hasAuthCallback = /[#&](?:access_token|refresh_token|type=magiclink|error_description)=/i.test(rawHash)
        || /[?&]code=[^&]+/i.test(rawSearch);
    const hasOtpExpiredErr = /[#&]error_code=otp_expired(?:&|$)/i.test(rawHash)
        || /[#&]error=access_denied(?:&|$)/i.test(rawHash);

    if (urlSig || queryShort || urlClaim || autoClaim || queryOpenDash) {
        try {
            const cleanParams = new URLSearchParams(window.location.search);
            ['sig', 'seg', 'signature', 'hash', 'r', 'claim', 'c', 'autoclaim', 'open_dash'].forEach((k) => cleanParams.delete(k));
            const nextSearch = cleanParams.toString();
            // Preserve #access_token hash until Supabase Auth consumes the magic link session
            const preserveHash = (hasAuthCallback && !hasOtpExpiredErr) ? rawHash : '';
            const nextUrl = window.location.pathname + (nextSearch ? `?${nextSearch}` : '') + preserveHash;
            window.history.replaceState(null, '', nextUrl);
        } catch (_) { /* ignore */ }
    }
    (async () => {
        try { await window.i18n?.ready; } catch (_) { /* ignore */ }
        if (hasOtpExpiredErr) {
            window.showToast?.(window.t('claim_otp_link_expired') || 'Sign-in link expired — enter the 6-digit code or sign in with Google.', 'warning');
        }
        if (hasAuthCallback && !hasOtpExpiredErr) {
            try { await refreshAuthState(); } catch (_) { /* ignore */ }
        }
        verifyReceiptByHash(sig || '', { shortCode });
    })();
})();

function renderVerifyTimeline(view, data) {
    const tlEl = document.getElementById('verify-timeline');
    if (!tlEl || !view) return;
    tlEl.textContent = '';

    const locale = typeof window.getVerifyLocale === 'function'
        ? window.getVerifyLocale()
        : (window.getValuonLang ? window.getValuonLang() : 'en');
    const tr = (key, fallback) => {
        const val = typeof window.t === 'function' ? window.t(key) : '';
        return (val && val !== key) ? val : fallback;
    };
    const nowTime = new Date().toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' });
    const issuedDate = (view.date && view.date !== '—') ? view.date : '';

    const steps = [];
    steps.push({
        tone: 'is-emerald',
        label: tr('timeline_issued', 'Issued & signed (Ed25519)'),
        time: issuedDate,
    });

    const isClaimed = Boolean(
        data?.alreadyClaimed
        || data?.isOwner
        || data?.isDemo
        || data?.receipt?.status === 'verified'
    );
    if (isClaimed) {
        steps.push({
            tone: 'is-blue',
            label: tr('timeline_claimed', 'Linked to buyer account'),
            time: issuedDate,
        });
    }

    const lc = view.lifecycleStatus || 'active';
    const rawChangedAt = data?.receipt?.statusChangedAt ?? data?.receipt?.status_changed_at ?? null;
    const changedStr = rawChangedAt ? (formatVerifyDate(rawChangedAt) || '') : '';
    const cleanRefundAmt = view.refundedFormatted
        ? String(view.refundedFormatted).replace(/^[−-]\s*/, '').trim()
        : '';
    const fallbackGrossAmt = (view.amount && view.amount !== '—') ? String(view.amount).trim() : '';

    const formatWithOptAmount = (tpl, amt) => (
        amt ? tpl.replace('{amount}', amt) : tpl.replace(/\s*\(\{amount\}\)/, '')
    );

    const passVerified = Boolean(data?.receipt?.refundPassVerified ?? data?.receipt?.refund_pass_verified);
    const passBadgeText = tr('timeline_pass_verified', 'Buyer verified (Valuon Pass)');
    const legacyPassBadgeText = tr('timeline_pass_verified_legacy', 'Valuon Pass used for this receipt (operation not specified)');
    const currencyCode = view.currency || data?.receipt?.currency || 'EUR';
    const rawRefundEvents = Array.isArray(data?.receipt?.refundEvents)
        ? data.receipt.refundEvents
        : (Array.isArray(data?.receipt?.refund_events) ? data.receipt.refund_events : []);
    const refundEvents = rawRefundEvents
        .filter((ev) => ev && typeof ev === 'object')
        .map((ev) => ({
            eventType: String(ev.eventType ?? ev.event_type ?? ''),
            amountDelta: Number(ev.amountDelta ?? ev.amount_delta ?? 0) || 0,
            reason: String(ev.reason ?? '').trim() || null,
            passVerified: Boolean(ev.passVerified ?? ev.pass_verified),
            createdAt: ev.createdAt ?? ev.created_at ?? null,
        }))
        .filter((ev) => ev.eventType === 'partially_refunded' || ev.eventType === 'refunded' || ev.eventType === 'voided')
        .sort((a, b) => (Date.parse(a.createdAt || '') || 0) - (Date.parse(b.createdAt || '') || 0));

    const fallbackStatusReason = String(view.statusReason || data?.receipt?.statusReason || data?.receipt?.status_reason || '').trim() || null;

    if (lc !== 'active' && refundEvents.length > 0) {
        const anyEventPass = refundEvents.some((ev) => ev.passVerified);
        const anyEventReason = refundEvents.some((ev) => Boolean(ev.reason));
        const isLegacyPass = !anyEventPass && passVerified;
        const lastReasonPrefix = tr('detail_last_refund_reason', 'Last refund reason');
        refundEvents.forEach((ev, idx) => {
            const evTime = ev.createdAt ? (formatVerifyDate(ev.createdAt) || '') : (changedStr || nowTime);
            const evAmtFmt = ev.amountDelta > 0 && typeof window.formatCurrency === 'function'
                ? window.formatCurrency(ev.amountDelta, currencyCode, locale)
                : '';
            const isLast = idx === refundEvents.length - 1;
            let tone = 'is-amber';
            let label = formatWithOptAmount(tr('timeline_partial', 'Partial refund ({amount})'), evAmtFmt);
            if (ev.eventType === 'voided') {
                tone = 'is-red';
                label = tr('timeline_voided', 'Voided by store');
            } else if (ev.eventType === 'refunded') {
                tone = 'is-red';
                label = formatWithOptAmount(tr('timeline_refunded', 'Refunded ({amount})'), evAmtFmt || cleanRefundAmt || fallbackGrossAmt);
            }
            const stepReason = ev.reason || (!anyEventReason && isLast && fallbackStatusReason ? fallbackStatusReason : '');
            const stepReasonPrefix = (!ev.reason && !anyEventReason && isLast && fallbackStatusReason && refundEvents.length > 1)
                ? lastReasonPrefix
                : '';
            steps.push({
                tone,
                label,
                time: evTime,
                reason: stepReason,
                reasonPrefix: stepReasonPrefix,
                badge: ev.passVerified ? passBadgeText : (isLegacyPass && isLast ? legacyPassBadgeText : ''),
                badgeTone: (!ev.passVerified && isLegacyPass && isLast) ? 'is-legacy' : '',
            });
        });
    } else if (lc === 'partially_refunded') {
        steps.push({
            tone: 'is-amber',
            label: formatWithOptAmount(tr('timeline_partial', 'Partial refund ({amount})'), cleanRefundAmt),
            time: changedStr || nowTime,
            reason: fallbackStatusReason || '',
            badge: passVerified ? passBadgeText : '',
        });
    } else if (lc === 'refunded') {
        steps.push({
            tone: 'is-red',
            label: formatWithOptAmount(tr('timeline_refunded', 'Refunded ({amount})'), cleanRefundAmt || fallbackGrossAmt),
            time: changedStr || nowTime,
            reason: fallbackStatusReason || '',
            badge: passVerified ? passBadgeText : '',
        });
    } else if (lc === 'voided') {
        steps.push({
            tone: 'is-red',
            label: tr('timeline_voided', 'Voided by store'),
            time: changedStr || nowTime,
            reason: fallbackStatusReason || '',
            badge: passVerified ? passBadgeText : '',
        });
    } else {
        steps.push({
            tone: 'is-emerald',
            label: tr('timeline_active', 'Verified active'),
            time: nowTime,
        });
    }

    const heading = document.createElement('div');
    heading.className = 'verify-timeline-heading';
    heading.textContent = tr('timeline_title', 'Receipt lifecycle');
    tlEl.appendChild(heading);

    const ul = document.createElement('ul');
    ul.className = 'verify-timeline-list';
    steps.forEach((step) => {
        const li = document.createElement('li');
        li.className = `verify-timeline-step ${step.tone}`;
        const labelEl = document.createElement('span');
        labelEl.className = 'verify-timeline-label';
        labelEl.textContent = step.label;
        li.appendChild(labelEl);
        if (step.time) {
            const timeEl = document.createElement('span');
            timeEl.className = 'verify-timeline-time';
            timeEl.textContent = step.time;
            li.appendChild(timeEl);
        }
        if (step.reason) {
            const reasonEl = document.createElement('div');
            reasonEl.className = 'verify-timeline-reason';
            reasonEl.textContent = step.reasonPrefix
                ? `${step.reasonPrefix}: ${step.reason}`
                : step.reason;
            li.appendChild(reasonEl);
        }
        if (step.badge) {
            const badgeRow = document.createElement('div');
            badgeRow.className = 'verify-timeline-badge-row';
            const badgeEl = document.createElement('span');
            badgeEl.className = `verify-timeline-pass-badge${step.badgeTone ? ` ${step.badgeTone}` : ''}`;
            const iconEl = document.createElement('i');
            iconEl.className = 'fa-solid fa-shield-halved';
            iconEl.setAttribute('aria-hidden', 'true');
            badgeEl.appendChild(iconEl);
            badgeEl.appendChild(document.createTextNode(` ${step.badge}`));
            badgeRow.appendChild(badgeEl);
            li.appendChild(badgeRow);
        }
        ul.appendChild(li);
    });
    tlEl.appendChild(ul);
    tlEl.style.display = 'block';
}

// Interactive Holographic Foil reflection on verified receipts (mouse / tilt, respects reduced motion)
(function initHolographicFoil() {
    const resultEl = document.getElementById('verify-result');
    if (!resultEl) return;
    const reduced = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (reduced) return;

    if (window.matchMedia && window.matchMedia('(hover: hover) and (pointer: fine)').matches) {
        resultEl.addEventListener('pointermove', (e) => {
            if (!resultEl.classList.contains('success')) return;
            const rect = resultEl.getBoundingClientRect();
            if (!rect.width) return;
            const pct = Math.max(0, Math.min(100, ((e.clientX - rect.left) / rect.width) * 100));
            resultEl.classList.add('is-holo-active');
            resultEl.style.setProperty('--holo-x', `${pct.toFixed(1)}%`);
        }, { passive: true });
        resultEl.addEventListener('pointerleave', () => {
            resultEl.classList.remove('is-holo-active');
        }, { passive: true });
    } else if (typeof window.DeviceOrientationEvent !== 'undefined' && typeof window.DeviceOrientationEvent.requestPermission !== 'function') {
        let rafPending = false;
        window.addEventListener('deviceorientation', (e) => {
            if (rafPending || typeof e.gamma !== 'number' || !resultEl.classList.contains('success')) return;
            rafPending = true;
            requestAnimationFrame(() => {
                rafPending = false;
                const clamped = Math.max(-35, Math.min(35, e.gamma));
                const pct = ((clamped + 35) / 70) * 100;
                resultEl.classList.add('is-holo-active');
                resultEl.style.setProperty('--holo-x', `${pct.toFixed(1)}%`);
            });
        }, { passive: true });
    }
})();