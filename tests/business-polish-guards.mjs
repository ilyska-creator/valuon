import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// Regression guards for Stage 5.7 & 5.8 browser audit findings
const panelSrc = readFileSync('js/business-panel.js', 'utf8');
assert.match(panelSrc, /get currentLocations\(\)/, 'panelState must expose currentLocations getter');
assert.match(panelSrc, /set currentLocations\(value\)/, 'panelState must expose currentLocations setter so business-shop-updated does not throw TypeError');

const notifSrc = readFileSync('js/dashboard-notifications.js', 'utf8');
const inviteBranchIdx = notifSrc.indexOf("if (type === 'shop_invite')");
assert.ok(inviteBranchIdx > 0, 'shop_invite handler must exist in dashboard-notifications.js');
const inviteBranchSnippet = notifSrc.slice(inviteBranchIdx, inviteBranchIdx + 200);
assert.match(inviteBranchSnippet, /const lang = getNotifLang\(\);/, 'shop_invite handler must define lang via getNotifLang()');

const settingsSrc = readFileSync('js/business-settings.js', 'utf8');
assert.match(settingsSrc, /setLegalLoadingState\('loading'/, 'business-settings.js must lock/skeleton Legal fields while loading');
assert.match(settingsSrc, /update_shop_settings_atomic/, 'business-settings.js must save Business + Legal atomically');
assert.match(settingsSrc, /computeLiveLegalStatus/, 'business-settings.js must update Legal status badge live on form edits');

const teamSrc = readFileSync('js/business-team.js', 'utf8');
assert.ok(!teamSrc.includes('setTimeout(() => focusFieldQuietly(locNameInput)'), 'Edit Location must not trigger focusFieldQuietly red error shake on open');

const cssSrc = readFileSync('css/business.css', 'utf8');
assert.match(cssSrc, /\.shop-reg-check input\[type="checkbox"\]:checked \+ \.team-custom-check::after[\s\S]*?rotate\(-45deg\)/, 'Legal checkbox checkmark must rotate(-45deg)');
assert.match(cssSrc, /@media \(prefers-reduced-motion: reduce\)[\s\S]*?\.is-field-error/, 'Reduced motion media query must disable shake/modal animations');

// 4.2.56 guards: personal receipt primary photo re-signing before save & fail-closed download signing
const receiptsSrc = readFileSync('js/receipts.js', 'utf8');
assert.match(receiptsSrc, /const primaryChanged = Boolean\(primary\?\.path\) && primary\.path !== \(baseline\?\.paths\?\.\[0\] \|\| ''\)/, '4.2.56: receipts.js must detect primary photo change before save_personal_receipt');
assert.match(receiptsSrc, /createSignedUrl\(primary\.path, SIGNED_URL_TTL\)/, '4.2.56: receipts.js must sign new primary photo before save_personal_receipt');
assert.ok(!receiptsSrc.includes('const urlSignedAt = Date.now();'), '4.2.56: resolveFreshReceiptUrl must not assume stored file_url was just signed on page load');

// 4.2.78 + F05 guards: public verify keeps ALL refund/void internal reasons private (neither statusReason nor per-event reasons)
const verifyEdgeSrc = readFileSync('supabase/functions/verify-receipt/index.ts', 'utf8');
assert.ok(!/responseRefundEvents[\s\S]{0,600}\breason:/.test(verifyEdgeSrc), 'F05: public verify-receipt refundEvents must not expose per-event reasons');
assert.ok(verifyEdgeSrc.includes('statusReason: null,'), 'F05: public verify-receipt must return statusReason: null');
const verifyJsSrc = readFileSync('js/verify.js', 'utf8');
assert.ok(!verifyJsSrc.includes('lastResultData.statusReason'), 'F05: verify.js must not copy internal statusReason');
assert.ok(!verifyJsSrc.includes('fallbackStatusReason'), 'F05: verify.js timeline must not render internal statusReason');

// 4.2.79 guards: full multi-line item names in mobile refund modal + 40-item refund math
assert.match(cssSrc, /\.lifecycle-item-name\s*\{[^}]*white-space:\s*normal;[^}]*overflow:\s*visible;/, '4.2.79: .lifecycle-item-name must wrap fully without ellipsis clipping');
assert.ok(!/\.lifecycle-item-name\s*\{[^}]*-webkit-line-clamp/.test(cssSrc), '4.2.79: .lifecycle-item-name must not clamp lines with ellipsis');
{
    // Verify 40-item receipt math: 40 × 3 × €12.50 = €1 500.00; -1 unit on item 40 = €1 487.50; uncheck item 40 = €1 462.50
    const items40 = Array.from({ length: 40 }, (_, i) => ({
        id: `it-${i + 1}`,
        item_name: `Кабель USB-C для зарядки и передачи данных ${i + 1}`,
        qty: 3,
        refunded_qty: 0,
        gross_total: 37.50,
    }));
    const calcLine = (it, selQty) => Math.round((it.gross_total * (selQty / it.qty)) * 100) / 100;
    const sumAll = Math.round(items40.reduce((s, it) => s + calcLine(it, 3), 0) * 100) / 100;
    const sumDec40 = Math.round(items40.reduce((s, it, idx) => s + calcLine(it, idx === 39 ? 2 : 3), 0) * 100) / 100;
    const sumUncheck40 = Math.round(items40.reduce((s, it, idx) => s + (idx === 39 ? 0 : calcLine(it, 3)), 0) * 100) / 100;
    assert.equal(sumAll, 1500.00);
    assert.equal(sumDec40, 1487.50);
    assert.equal(sumUncheck40, 1462.50);
}

// 4.2.80 guards: reason field remains visible above action bar on 430px keyboard height
assert.match(cssSrc, /#receipt-lifecycle-modal \.lifecycle-modal-form\s*\{[^}]*scroll-padding-bottom:\s*152px;/, '4.2.80: lifecycle-modal-form must reserve scroll-padding-bottom for sticky actions');
assert.match(cssSrc, /@media \(max-height:\s*540px\)\s*\{[\s\S]*?#receipt-lifecycle-modal \.modal-actions\.confirm-actions\s*\{[^}]*position:\s*static;/, '4.2.80: sticky action bar must unstick at short keyboard viewport heights');
const refundsSrc = readFileSync('js/business-refunds.js', 'utf8');
assert.match(refundsSrc, /function ensureReasonInputVisible\(/, '4.2.80: business-refunds.js must scroll reason textarea above sticky action bar on focus/resize');
assert.match(refundsSrc, /window\.visualViewport\.addEventListener\('resize'/, '4.2.80: business-refunds.js must react to visualViewport resize when keyboard opens');

// 4.2.22 guards: sale-time SKU snapshot across regular cashier, Quick POS, refund modal, and signature compatibility
const cashierSrc = readFileSync('js/business-cashier.js', 'utf8');
assert.match(cashierSrc, /catalogSku[\s\S]{0,80}sku:/, '4.2.22: regular cashier must send catalogSku as sku in issue-receipt payload');
const qposSrc = readFileSync('js/business-quick-pos.js', 'utf8');
assert.match(qposSrc, /sku:\s*String\(prod\.sku \|\| ''\)\.trim\(\)\.slice\(0,\s*80\)/, '4.2.22: Quick POS must capture catalog prod.sku on cart items');
assert.match(qposSrc, /it\.sku[\s\S]{0,60}sku:/, '4.2.22: Quick POS must send item sku in issue-receipt payload');
assert.match(panelSrc, /receipt_items\([\s\S]{0,200}\bsku\b/, '4.2.22: business-panel RECEIPTS_SELECT_FULL must select receipt_items.sku');
assert.match(refundsSrc, /lifecycle-item-sku/, '4.2.22: refund modal must render SKU badge when item.sku is present');
assert.match(refundsSrc, /SKU:\s*\$\{escapeHtml\(skuStr\)\}/, '4.2.22: refund modal must display SKU separately from serial_number');
assert.match(cssSrc, /\.lifecycle-item-sku\b/, '4.2.22: business.css must style .lifecycle-item-sku');
const sigSrc = readFileSync('supabase/functions/_shared/receipt-signature.ts', 'utf8');
assert.ok(!/\bsku\b/.test(sigSrc), '4.2.22: receipt-signature.ts must not include sku so historical Ed25519 signatures remain valid');

console.log('PASS business-polish-guards.mjs');
