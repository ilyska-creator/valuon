// Optional smoke test from the project root. Requires Chrome and playwright-core.
// Only local files and synthetic responses are served. No live auth or business data.
import { createRequire } from 'node:module';
import assert from 'node:assert/strict';
const { chromium } = createRequire(import.meta.url)('playwright-core');
const browser = await chromium.launch({ channel: 'chrome', headless: true });
try {
    const page = await browser.newPage({
        viewport: { width: 320, height: 680 }, locale: 'ru-RU', serviceWorkers: 'block',
    });
    const errors = [];
    page.on('pageerror', err => errors.push(err.message));
    page.setDefaultTimeout(6000);
    await page.route('**/*', route => {
        const { hostname, pathname } = new URL(route.request().url());
        const script = body => route.fulfill({ contentType: 'application/javascript', body });
        if (hostname === 'challenges.cloudflare.com') return script(`
            window.turnstile = {
                render(selector, options) {
                    if (options.language !== 'en') throw Error('Expected English captcha');
                    options.callback('mock');
                    return '1';
                },
                reset() {}, getResponse() { return 'mock'; }
            };
        `);
        if (hostname !== 'valuon.test') return route.abort();
        if (pathname === '/js/founder-supabase.js') return script(`
            let verified = false;
            export const founderSupabase = { auth: { getSession: async () => ({ data: null }) } };
            export async function founderLoginWithUsername() {}
            export async function founderSignOut() { verified = false; }
            export async function verifyFounderTotp() { verified = true; }
            export async function callFounderApi(args) {
                if (!verified) throw { code: 'mfa_required', payload: { mfa_configured: true } };
                if (args.action === 'session') return { founder: { username: 'test-founder' } };
                const lead = {
                    id: 'a', shop_name: args.search || 'Test Repairs', email: 'shop@example.com',
                    status: 'new', lang: 'en', created_at: '2026-12-30',
                };
                if (args.search === 'old') await new Promise(resolve => window.finishSearch = resolve);
                if (args.action === 'get_lead') await new Promise(resolve => window.finishDrawer = resolve);
                return { items: [lead], lead, total: 1, counts: { all: 1, new: 1 },
                    analytics: { funnel: { total_leads: 1 }, series: [] } };
            }
        `);
        if (!/^\/(founder\.html|css\/[\w.-]+|js\/[\w.-]+|assets\/favicon\.png)$/.test(pathname)) return route.abort();
        return route.fulfill({ path: process.cwd() + pathname });
    });
    await page.goto('https://valuon.test/founder.html');
    await page.click('#founder-login-btn');
    assert.match(await page.innerText('#founder-login-error'), /Enter/);
    await page.fill('#founder-username', 'tester');
    await page.fill('#founder-password', 'sample');
    await page.click('#founder-show-password');
    assert.equal(await page.getAttribute('#founder-password', 'type'), 'text');
    await page.click('.auth-top-actions button');
    await page.click('#founder-login-btn');
    await page.click('#founder-totp-btn');
    assert.match(await page.innerText('#founder-totp-error'), /six/);
    await page.fill('#founder-totp-code', '123456');
    await page.click('#founder-totp-btn');
    await page.waitForSelector('tr[data-lead-id]');
    assert.equal(await page.getAttribute('html', 'lang'), 'ru');
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 320);
    await page.setViewportSize({ width: 1180, height: 770 });
    await page.click('#founder-theme-btn');
    await page.fill('#leads-search', 'old');
    await page.waitForFunction(() => !!window.finishSearch);
    await page.fill('#leads-search', 'newest');
    await page.waitForSelector('#leads-tbody :text("newest")');
    await page.evaluate(() => window.finishSearch());
    assert.match(await page.innerText('#leads-tbody'), /newest/);
    await page.click('tr[data-lead-id]');
    await page.waitForFunction(() => !!window.finishDrawer);
    await page.keyboard.press('Escape');
    await page.evaluate(() => window.finishDrawer());
    assert.equal(await page.innerHTML('#drawer-body'), '');
    await page.click('[data-tab=pilots]');
    await page.keyboard.press('ArrowRight');
    await page.waitForSelector('.founder-kpi');
    await page.click('#founder-logout-btn');
    await page.waitForSelector('#founder-login-form');
    assert.equal(await page.inputValue('#leads-search'), '');
    assert.equal(await page.getAttribute('html', 'lang'), 'en');
    assert.deepEqual(errors, []);
    console.log('PASS founder-browser');
} finally {
    await browser.close();
}
