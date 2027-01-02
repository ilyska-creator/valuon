// Optional Chrome test. Only local assets and synthetic receipts, no live requests.
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
const { chromium } = createRequire(import.meta.url)('playwright-core');
const browser = await chromium.launch({ channel: 'chrome' });
try {
    for (const width of [390, 1366]) {
        const page = await browser.newPage({ viewport: { width, height: 844 },
            locale: 'en-US', timezoneId: 'America/Los_Angeles', serviceWorkers: 'block' });
        page.setDefaultTimeout(6000);
        const errors = [];
        page.on('pageerror', err => errors.push(err.message));
        await page.route('**/*', route => {
            const { hostname, pathname } = new URL(route.request().url());
            if (hostname !== 'valuon.test') return route.abort();
            const script = body => route.fulfill({ contentType: 'application/javascript', body });
            if (pathname === '/js/supabase-client.js') return script(`
                export const SUPABASE_URL = 'https://valuon.test', SUPABASE_ANON_KEY = 'test';
                export const supabase = {auth:{getSession:async()=>({data:{session:null}}),onAuthStateChange(){}}};
            `);
            if (pathname === '/js/verify.js') return script(readFileSync('js/verify.js','utf8') +
                '\nwindow.verifyTest = {buildDemoReceiptPayload, showResult, computeWarrantyStatus};');
            if (pathname === '/storage/v1/object/public/shop-logos/old/logo.png')
                return route.fulfill({ path: 'assets/favicon.png' });
            if (pathname === '/verify.html' || /^\/(js|css|assets|i18n)\//.test(pathname))
                return route.fulfill({ path: pathname.slice(1) });
            return route.abort();
        });
        await page.goto('https://valuon.test/verify.html');
        await page.waitForFunction(() => window.verifyTest && window.i18n);
        await page.evaluate(() => window.i18n.ready);
        for (const version of [1, 2, 3, 4, 1]) {
            const result = await page.evaluate(v => {
                const { buildDemoReceiptPayload, showResult, computeWarrantyStatus } = window.verifyTest;
                const data = buildDemoReceiptPayload('partial');
                data.receipt.sigVersion = v;
                data.receipt.purchaseDate = '2026-05-04';
                data.shop.logoPath = v === 4 ? 'old/logo.png' : null;
                showResult('success', data);
                const chip = document.getElementById('verify-crypto-version');
                const logo = document.getElementById('result-shop-logo');
                return {
                    label: chip.textContent, legacy: chip.classList.contains('verify-crypto-chip--legacy'),
                    scope: document.getElementById('verify-crypto-scope').textContent,
                    hasDate: document.getElementById('result-receipt-date').textContent.includes('04/05/2026'),
                    warranty: computeWarrantyStatus('2026-05-04', 0, 2).formatted,
                    logo: logo.style.display === 'none' ? null : logo.src,
                };
            }, version);
            assert.ok(result.label.startsWith('v' + version + ' ·'), JSON.stringify(result));
            assert.equal(result.legacy, version === 1);
            assert.equal(result.scope.includes('seller details at issue'), version === 4);
            assert.ok(result.hasDate);
            assert.equal(result.warranty, '06/05/2026');
            assert.equal(result.logo, version === 4 ? 'https://valuon.test/storage/v1/object/public/shop-logos/old/logo.png' : null);
        }
        assert.deepEqual(errors, []);
        await page.close();
        console.log('PASS Verify', width);
    }
} finally { await browser.close(); }
