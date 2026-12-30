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

console.log('PASS business-polish-guards.mjs');
