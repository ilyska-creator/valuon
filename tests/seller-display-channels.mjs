import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolveReceiptSellerDisplay } from '../js/seller-display.js';

const liveShop = {
    shop_name: 'City Repairs',
    contact_phone: '+447700900111',
    contact_email: 'live@cityrepairs.test',
    address: '99 Live Address, London',
    tax_id: 'LIVE-TAX-999',
};

// 1. v4 receipt with Hidden contacts must NEVER leak live shop contacts or live tax_id
const hiddenV4Receipt = {
    sig_version: 4,
    shop_name: 'City Repairs',
    location_name: 'Oxford Street',
    address: '10 Oxford St, London',
    seller_snapshot: {
        version: 1,
        business: { name: 'City Repairs', country: 'GB', website: 'https://cityrepairs.test' },
        location: {
            name: 'Oxford Street',
            address: '10 Oxford St, London',
            country: 'GB',
            phone_mode: 'hidden',
            email_mode: 'hidden',
            phone: null,
            email: null,
        },
        legal: {
            name: 'Legal Repairs Ltd',
            registration_number: '12345678',
            vat_number: 'GB123456789',
            registered_address: '25 Business Road, London',
        },
    },
};

const hiddenDisplay = resolveReceiptSellerDisplay(hiddenV4Receipt, liveShop, { lang: 'en' });
assert.equal(hiddenDisplay.hasSnapshot, true);
assert.equal(hiddenDisplay.phone, null, 'Hidden phone must remain null even when live shop has contact_phone');
assert.equal(hiddenDisplay.email, null, 'Hidden email must remain null even when live shop has contact_email');
assert.equal(hiddenDisplay.address, '10 Oxford St, London');
assert.equal(hiddenDisplay.showBranchName, true);
assert.ok(hiddenDisplay.legalLines.some((l) => l.includes('Legal Repairs Ltd')), 'Legal name must appear in legalLines');
assert.ok(hiddenDisplay.legalLines.some((l) => l.includes('GB123456789')), 'VAT number must appear in legalLines');

// 2. v4 receipt with public/custom contacts shows snapshot contacts, not live shop contacts
const customV4Receipt = {
    ...hiddenV4Receipt,
    seller_snapshot: {
        ...hiddenV4Receipt.seller_snapshot,
        location: {
            ...hiddenV4Receipt.seller_snapshot.location,
            phone_mode: 'custom',
            email_mode: 'custom',
            phone: '+44111222333',
            email: 'oxford@cityrepairs.test',
        },
    },
};
const customDisplay = resolveReceiptSellerDisplay(customV4Receipt, liveShop, { lang: 'en' });
assert.equal(customDisplay.phone, '+44111222333');
assert.equal(customDisplay.email, 'oxford@cityrepairs.test');

// 2b. v4 receipt with unconfirmed legal (seller_snapshot.legal = null) must NEVER leak legacy receipt.tax_id or shop.tax_id
const unconfirmedV4Receipt = {
    sig_version: 4,
    shop_name: 'City Repairs',
    tax_id: 'OLD-LEGACY-TAX-123',
    address: '10 Oxford St, London',
    seller_snapshot: {
        version: 1,
        business: { name: 'City Repairs', country: 'GB', website: null },
        location: { name: 'City Repairs', address: '10 Oxford St, London', country: 'GB', phone_mode: 'inherit', email_mode: 'inherit', phone: null, email: null },
        legal: null,
    },
};
const unconfirmedDisplay = resolveReceiptSellerDisplay(unconfirmedV4Receipt, liveShop, { lang: 'en' });
assert.equal(unconfirmedDisplay.hasSnapshot, true);
assert.equal(unconfirmedDisplay.legacyTaxId, null, 'v4 receipt must never leak legacy tax_id');
assert.deepEqual(unconfirmedDisplay.legalLines, [], 'Unconfirmed v4 receipt must have no legalLines');

// 3. Legacy v1-v3 receipt without seller_snapshot preserves live shop contact fallback
const legacyReceipt = {
    sig_version: 3,
    shop_name: 'City Repairs',
    address: '10 Oxford St, London',
};
const legacyDisplay = resolveReceiptSellerDisplay(legacyReceipt, liveShop, { lang: 'en' });
assert.equal(legacyDisplay.hasSnapshot, false);
assert.equal(legacyDisplay.phone, '+447700900111');
assert.equal(legacyDisplay.email, 'live@cityrepairs.test');

// 4. Wiring guards across regular cashier, Buyer Dashboard, and issue-receipt replay
const cashierSrc = readFileSync('js/business-cashier.js', 'utf8');
assert.match(cashierSrc, /resolveAuthoritativeIssuedReceipt\(/, 'business-cashier.js must assemble success receipt via resolveAuthoritativeIssuedReceipt');
const issueUtilsSrc = readFileSync('js/receipt-issue-utils.js', 'utf8');
assert.match(issueUtilsSrc, /seller_snapshot:\s*sellerSnapshot/, 'receipt-issue-utils.js must preserve seller_snapshot');

const receiptsSrc = readFileSync('js/receipts.js', 'utf8');
assert.match(receiptsSrc, /resolveReceiptSellerDisplay\(r,\s*info \|\| null\)/, 'receipts.js must resolve Buyer Dashboard contacts via resolveReceiptSellerDisplay');
assert.match(receiptsSrc, /\[sellerDisplay\.phone,\s*sellerDisplay\.email\]/, 'receipts.js must read sellerDisplay.phone and sellerDisplay.email');

const issueSrc = readFileSync('supabase/functions/issue-receipt/index.ts', 'utf8');
const issueRespSrc = readFileSync('supabase/functions/_shared/issue-receipt-response.ts', 'utf8');
assert.match(issueRespSrc, /sig_version,\s*seller_snapshot,\s*warranty_terms/, 'EXISTING_RECEIPT_SELECT must select seller_snapshot');
assert.match(issueRespSrc, /seller_snapshot:\s*existing\.seller_snapshot\s*\?\?\s*null/, 'buildReplayIssueResponse must return seller_snapshot');
assert.ok((issueSrc.match(/buildReplayIssueResponse\(/g) || []).length >= 3, 'All idempotent_replay branches in issue-receipt must use buildReplayIssueResponse');

// 5. Stage 8.4 guards: legacy receipt with shop=null never throws; PDF badge; mobile CSS; dashboard i18n
const legacyNullShopDisplay = resolveReceiptSellerDisplay(legacyReceipt, null, { lang: 'en' });
assert.equal(legacyNullShopDisplay.hasSnapshot, false);
assert.equal(legacyNullShopDisplay.businessName, 'City Repairs');
assert.equal(legacyNullShopDisplay.address, '10 Oxford St, London');
assert.equal(legacyNullShopDisplay.phone, null);
assert.equal(legacyNullShopDisplay.email, null);

const receiptTplSrc = readFileSync('js/receipt-template.js', 'utf8');
assert.match(receiptTplSrc, /'Digitally signed'/, 'PDF receipt badge must use Digitally signed wording');

const bizCssSrc = readFileSync('css/business.css', 'utf8');
assert.match(bizCssSrc, /#create-shop-view\s*\{/, 'Mobile cookie-banner clearance must target #create-shop-view');
assert.match(bizCssSrc, /\.loc-mode-header\s*\{[\s\S]*flex-direction:\s*column/, 'Mobile CSS must stack .loc-mode-header vertically on narrow screens');

const dashNotifSrc = readFileSync('js/dashboard-notifications.js', 'utf8');
assert.doesNotMatch(dashNotifSrc, /window\.getTranslations/, 'dashboard-notifications.js must not call nonexistent window.getTranslations');

// 6. Stage 8.5 guards: explicit location selector, safe archive/delete RPC, per-location POS memory
const bizHtmlSrc = readFileSync('business.html', 'utf8');
assert.match(bizHtmlSrc, /id="terminal-branch-select"/, 'business.html must include explicit #terminal-branch-select');
assert.match(bizHtmlSrc, /id="terminal-edit-id"/, 'business.html must include #terminal-edit-id for editing registers');

const bizPanelSrc = readFileSync('js/business-panel.js', 'utf8');
assert.match(bizPanelSrc, /manage_pos_terminal_delete_or_archive/, 'business-panel.js must call manage_pos_terminal_delete_or_archive RPC');
assert.match(bizPanelSrc, /POS_EXPLICIT_NONE/, 'business-panel.js must track per-location explicit No register choice');

// 7. Stage 8.6 guards: archived locations group, no silent move, 3-dot menu, Quick POS shared memory, buyer inflight shop refresh
assert.match(bizPanelSrc, /terminal_archived_locations_group/, 'business-panel.js must render separate Archived locations group');
assert.match(bizPanelSrc, /termIsArchivedBranch/, 'openTerminalForm must preserve archived location_id instead of moving to first active branch');
assert.match(bizPanelSrc, /btn-terminal-menu/, 'POS terminal cards must use accessible 3-dot actions menu');
assert.match(bizPanelSrc, /COUNTRY_DEFAULT_TIMEZONE/, 'Registration must map country to default timezone');

const qposSrc = readFileSync('js/business-quick-pos.js', 'utf8');
assert.match(qposSrc, /panelState\.getSavedPosTerminalId/, 'Quick POS must read shared per-location saved terminal');
assert.match(qposSrc, /panelState\.savePosTerminalId/, 'Quick POS must persist selected terminal to shared storage');

assert.match(receiptsSrc, /buyerShopInfoInflight/, 'Buyer Dashboard must await in-flight shop prefetch to hydrate legacy receipt contacts');
assert.match(receiptTplSrc, /digitallySigned:\s*'Подписано ЭЦП'/, 'Russian PDF must localize Digitally signed badge');

// 8. Stage 8.7 guards: public verify-receipt hides issuedByName from non-staff; Cashier Activity feed wired
const verifyEdgeSrc = readFileSync('supabase/functions/verify-receipt/index.ts', 'utf8');
assert.match(verifyEdgeSrc, /issuedByName:\s*canManageShopReceipt\s*\?\s*\(receipt\.issued_by_name \?\? null\)\s*:\s*null/, 'verify-receipt must not expose issuedByName to public callers');

const teamSrc = readFileSync('js/business-team.js', 'utf8');
assert.match(teamSrc, /get_shop_staff_activity/, 'business-team.js must load get_shop_staff_activity feed');

// 9. Stage 8.8 guards: archived terminal activation guard, Quick POS explicit No register & days warranty presets
const posUtilsSrc = readFileSync('js/pos-terminal-utils.js', 'utf8');
assert.match(bizPanelSrc, /CANNOT_ACTIVATE_TERMINAL_IN_ARCHIVED_LOCATION/, 'business-panel.js must handle archived location activation guard');
assert.match(posUtilsSrc, /savedRaw === POS_EXPLICIT_NONE/, 'Shared POS selector must preserve explicit No register choice');
assert.match(qposSrc, /resolveEffectiveTerminalId/, 'Quick POS must delegate terminal selection to shared pos-terminal-utils');
assert.match(qposSrc, /warrantyDays:\s*wDays/, 'Quick POS custom item must persist warrantyDays');
assert.match(bizHtmlSrc, /id="qpos-custom-warranty-unit"/, 'business.html must include Quick POS custom warranty unit selector');
assert.match(bizHtmlSrc, /data-qpos-warranty-preset="90:days"/, 'business.html must include Quick POS warranty day presets');

// 10. Stage 8.9–8.11 guards: Restore archived locations UI, Escape/a11y, archived receipt history access, catalog import int validation
assert.match(bizHtmlSrc, /id="team-loc-subtabs"/, 'business.html must include Active/Archived location tabs');
assert.match(bizHtmlSrc, /id="team-loc-prefix-conflict"/, 'business.html must include archived prefix conflict prompt');
assert.match(teamSrc, /restore_shop_location/, 'business-team.js must call restore_shop_location RPC');
assert.match(teamSrc, /PREFIX_BELONGS_TO_ARCHIVED_LOCATION/, 'business-team.js must handle PREFIX_BELONGS_TO_ARCHIVED_LOCATION prompt');
assert.match(teamSrc, /PREFIX_LOCKED_AFTER_RECEIPTS/, 'business-team.js must translate PREFIX_LOCKED_AFTER_RECEIPTS');
assert.match(teamSrc, /REGISTER_INFO_UNAVAILABLE/, 'handleRestoreLocation must fail closed if register list fails to load');
assert.match(teamSrc, /attachModalA11y\(restoreLocModal/, 'Restore modal must wire attachModalA11y for focus trap and Escape');
assert.match(bizPanelSrc, /loadArchivedLocations/, 'business-panel.js must load archived locations so historical receipts remain searchable');

const catalogImportSrc = readFileSync('js/catalog-import.js', 'utf8');
assert.match(catalogImportSrc, /Number\.isInteger\(warParsed\.value\)/, 'catalog-import.js must reject fractional warranty values without rounding');

// 12. Stage 8.12 guards: staff archived history locations RPC + buyer dashboard validateWarrantyInput
assert.match(bizPanelSrc, /get_shop_receipt_history_locations/, 'business-panel.js must load archived history locations via get_shop_receipt_history_locations RPC');
const dashFormsSrc = readFileSync('js/dashboard-item-forms.js', 'utf8');
assert.match(dashFormsSrc, /validateWarrantyInput\(curRaw,\s*curUnit\)/, 'dashboard-item-forms.js must validate edited warranty with shared validateWarrantyInput');

// 13. Visual audit guards: zero --bg-card typos in business.css; refund item serial & wrap
assert.doesNotMatch(bizCssSrc, /--bg-card/, 'business.css must use --card-bg (never nonexistent --bg-card)');
const refundsSrc = readFileSync('js/business-refunds.js', 'utf8');
assert.match(refundsSrc, /lifecycle-item-serial/, 'Partial refund modal must display item IMEI/serial number when present');

// 14. Quick POS #quick-pos hash routing & slide transition guards
assert.match(bizPanelSrc, /isQuickPosHash/, 'business-panel.js must detect #quick-pos hash on load and hashchange');
assert.match(qposSrc, /#quick-pos/, 'business-quick-pos.js must sync #quick-pos URL hash on open/close');
assert.match(bizCssSrc, /qposPaneInRight/, 'business.css must animate inner Quick POS panes without breaking position:fixed children');

// 11. Stage 8.10 guards: Quick POS location switch resets terminal, warranty limits synced, 16px mobile inputs, no duplicate prefix catch
assert.match(qposSrc, /selectedLocationId = val;\s*selectedTerminalId = null;/, 'Switching location in Quick POS must reset selectedTerminalId so new branch loads its own saved register');
assert.match(qposSrc, /MAX_WARRANTY_DAYS = WARRANTY_LIMITS\.days/, 'Quick POS must use shared WARRANTY_LIMITS.days');
assert.match(qposSrc, /MAX_WARRANTY_MONTHS = WARRANTY_LIMITS\.months/, 'Quick POS must use shared WARRANTY_LIMITS.months');
assert.match(bizCssSrc, /\.qpos-custom-input,\s*\.qpos-warranty-unit,/, 'Mobile 16px rule must cover Quick POS custom inputs and warranty unit');
assert.equal((teamSrc.match(/includes\('PREFIX_BELONGS_TO_ARCHIVED_LOCATION'\) && locPrefixConflictEl/g) || []).length, 1, 'PREFIX_BELONGS_TO_ARCHIVED_LOCATION conflict UI must exist only in location form handler');
assert.match(teamSrc, /will be able to issue new receipts at this location again/, 'Restore modal must use accurate staff access copy');
assert.match(bizHtmlSrc, /id="restore-location-modal"/, 'business.html must include dedicated Restore Location modal');
assert.match(teamSrc, /openRestoreLocationConfirmModal/, 'handleRestoreLocation must open custom modal after fresh server fetch');

console.log('PASS seller-display-channels.mjs');
