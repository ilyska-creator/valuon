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
            const shop = { id:'test-shop', shop_name:'Workshop', kind:'real', activity:'active', pilot:{}, channel:'direct' };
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
                if (args.action === 'overview') return { businesses:1, new_leads:1, tasks:[], events:[] };
                if (args.action === 'directory') return { items:[shop], total:1, total_pages:1 };
                if (args.action === 'business') return shop;
                if (args.action === 'save_business') {
                    Object.assign(shop, args);
                    return { result: shop };
                }
                if (args.action === 'create_lead' || args.action === 'save_lead') {
                    return {result:{...lead,shop_name:args.name || 'Manual',channel:args.channel}};
                }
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
    await page.waitForSelector('[data-queue=new]');
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 320);
    assert.ok(await page.locator('.founder-nav').evaluate(n => n.scrollWidth <= n.clientWidth));
    assert.equal(await page.innerText('.brand-pill'), 'CRM');
    for (const width of [390, 900, 901, 1280, 320]) {
        await page.setViewportSize({ width, height: 680 });
        await page.waitForSelector(width <= 900 ? '.bottom-nav' : '.sidebar-nav');
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
        assert.equal(await page.locator('.founder-tab:visible').count(), 5);
        assert.equal(await page.locator('.founder-tab.active').innerText(), 'Обзор');
    }
    await page.click('[data-tab=businesses]');
    await page.click('[data-shop-id]');
    await page.check('#direct-pilot');
    await page.selectOption('#shop-kind','demo');
    await page.fill('#follow-action','Call back');
    await page.click('#workspace-form button[type=submit]');
    assert.match(await page.innerText('#workspace-message'), /время/);
    await page.fill('#follow-at','2027-01-03T14:00');
    await page.click('#workspace-form button[type=submit]');
    await page.waitForSelector('#workspace-message.is-saved');
    await page.click('#drawer-close-btn');
    await page.click('[data-tab=leads]');
    await page.click('#new-lead');
    await page.fill('#contact-name','Manual');
    await page.selectOption('#follow-channel','instagram');
    await page.click('#workspace-form button[type=submit]');
    await page.waitForSelector('#drawer-save-btn');
    assert.equal(await page.inputValue('#follow-channel'), 'instagram');
    await page.click('#drawer-save-btn');
    await page.waitForSelector('#drawer-save-msg.is-saved');
    await page.click('#drawer-close-btn');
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
    await page.waitForSelector('#analytics-content .founder-kpi');
    await page.click('#founder-logout-btn');
    await page.waitForSelector('#founder-login-form');
    assert.equal(await page.inputValue('#leads-search'), '');
    assert.equal(await page.getAttribute('html', 'lang'), 'en');
    assert.deepEqual(errors, []);
    console.log('PASS founder-browser');
} finally {
    await browser.close();
}
