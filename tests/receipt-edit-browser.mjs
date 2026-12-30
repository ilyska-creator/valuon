// Optional Chrome smoke test. Intercept every request, including the Auth module.
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
const { chromium } = createRequire(import.meta.url)('playwright');
const browser = await chromium.launch({ channel: 'chrome', headless: true });
const html = readFileSync('dashboard.html', 'utf8')
    .replace(/<script\b[^>]*type="module"[^>]*>[\s\S]*?<\/script>/g, '');
const source = readFileSync('js/receipts.js', 'utf8');
try {
    for (const width of [390, 1366]) {
        const page = await browser.newPage({ viewport: { width, height: 844 }, locale: 'ru-RU', serviceWorkers: 'block' });
        page.setDefaultTimeout(8500);
        const errors = [];
        page.on('console', m => {
            if (m.text().startsWith('[receipts:save:saved]')) errors.push(m.text());
        });
        page.on('pageerror', e => { errors.push(e.message); console.error(e.message); });
        await page.route('**/*', route => {
            const url = new URL(route.request().url());
            if (url.hostname !== 'valuon.test') return route.abort();
            const file = url.pathname.slice(1);
            const js = body => route.fulfill({ contentType: 'application/javascript', body });
            if (file === 'dashboard') return route.fulfill({ contentType: 'text/html', body: html });
            if (file === 'js/supabase-client.js') return js('export const supabase={}, SUPABASE_URL="test", SUPABASE_ANON_KEY="test";');
            if (file === 'js/receipts.js') return js(source + '\nexport {createUploadModal};');
            if (/^(js|css|assets|i18n)\//.test(file)) return route.fulfill({ path: file });
            return route.abort();
        });
        await page.goto('https://valuon.test/dashboard');
        // Simulate a cached dashboard shell without the review panel on desktop.
        if (width === 1366) await page.locator('#receipt-edit-review').evaluate(el => el.remove());
        await page.evaluate(async () => {
            await window.i18n.ready;
            const { createUploadModal } = await import('/js/receipts.js');
            window.cache = await import('/js/offline-cache.js');
            window.saved = [];
            window.removed = [];
            window.old = {
                id: 'one', receipt_name: 'Lamp', store_name: 'Demo', amount: 23, currency: 'EUR',
                purchase_date: '2025-01-01', revision: 1, item_id: 7, items: { id: 7, name: 'Lamp' },
                attachments: [{ path: 'user/old.png', type: 'image/png', name: 'old.png' }],
            };
            window.latest = { ...old, amount: 99, revision: 2, item_id: null, items: null,
                attachments: [{ path: 'user/new.png', type: 'image/png', name: 'new.png' }] };
            window.server = old;
            window.failure = 'RECEIPT_VERSION_CONFLICT';
            const client = {
                from() {
                    return {
                        select() { return this; }, eq() { return this; }, order() { return this; },
                        not() { return this; }, in() { return this; }, neq() { return this; }, limit() { return { data: [] }; },
                        range() { return { data: [], count: 0 }; }, maybeSingle() { return { data: server }; }
                    };
                },
                storage: { from: () => ({
                    upload: async () => ({}), createSignedUrl: async () => ({ data: { signedUrl: 'test' } }),
                    remove: async paths => { removed.push(...paths); return {}; },
                }) },
                async rpc(name, args) {
                    if (name !== 'save_personal_receipt') throw Error(name);
                    saved.push(args);
                    if (failure === 'network') throw new TypeError('network');
                    if (failure) return { error: { code: 'P0001', message: failure } };
                    return { data: args.p_receipt_id || 'created' };
                },
            };
            window.renderCurrencyOptions(document.getElementById('upload-receipt-currency'), 'ru');
            window.editor = createUploadModal(client, 'user');
            await cache.saveOfflineSnapshot('user', 'receipts_split', {
                personalReceipts: [old, {id:'two'}], businessReceipts: [{id:'shop'}], personalSummary: {total:2}
            });
            editor.openEdit(old);
        });
        const submit = page.locator('#upload-receipt-form button[type=submit]');
        const review = page.locator('#receipt-edit-review');
        const title = page.locator('#upload-receipt-name');
        const file = { name:'draft.pdf', mimeType:'application/pdf', buffer:Buffer.from('%PDF-1.4\n%%EOF') };
        await title.fill('Edited');
        await page.locator('#modal-file-input').setInputFiles(file);
        await page.locator('#modal-files-list').getByText('draft.pdf').first().waitFor();
        await submit.click();
        await review.waitFor();
        assert.equal(await review.locator('h3').innerText(), 'Чек был изменён');
        assert.equal(await review.evaluate(el => getComputedStyle(el).backgroundColor), "rgba(245, 158, 11, 0.11)");
        assert.equal(await review.locator('button').count(), 1);
        assert.equal(await review.locator('button').innerText(), 'Обновить данные');
        assert.equal(await title.inputValue(), 'Edited');
        assert(await review.evaluate(el => el.contains(document.activeElement)));
        assert(await submit.isDisabled());
        assert.deepEqual(await page.evaluate(() => saved[0].p_receipt.expected_item_ids), ['7']);
        assert.deepEqual(await page.evaluate(() => removed), [await page.evaluate(() => saved[0].p_receipt.attachments[1].path)]);
        await page.evaluate(() => { window.server = latest; window.failure = null; });
        await review.locator('button').click();
        await review.getByText(/Edited/).click();
        await review.locator('button').filter({ hasText: 'draft.pdf' }).click();
        await page.locator('#modal-files-list').getByText('draft.pdf').first().waitFor();
        await page.locator('[data-remove-file-idx="1"]').click();
        assert.equal(await page.locator('#upload-receipt-amount').inputValue(), '99');
        assert.equal(await title.inputValue(), 'Edited');
        assert.equal(await page.evaluate(() => saved.length), 1);
        assert(await review.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
        await submit.click();
        await page.locator('#upload-modal').waitFor({ state: 'hidden' });
        const result = await page.evaluate(() => saved[1]);
        assert.equal(result.p_receipt.expected_revision, 2);
        assert.equal(result.p_receipt.amount, 99);
        assert.deepEqual(result.p_item_ids, []);
        assert.deepEqual(result.p_receipt.attachments.map(f => f.path), ['user/new.png']);
        const snap = await page.evaluate(async () => (await cache.loadOfflineSnapshot('user','receipts_split')).payload);
        assert.equal(snap.personalReceipts.length, 2);
        assert.equal(snap.personalReceipts[0].id, 'one');
        assert.equal(snap.personalReceipts[0].receipt_name, 'Edited');
        assert.equal(snap.personalReceipts[0].amount, 99);
        assert.equal(snap.personalReceipts[0].revision, null);
        assert.deepEqual(snap.personalReceipts[0].attachments.map(f => f.path), ['user/new.png']);
        assert.equal(snap.personalReceipts[0].item_id, null);
        assert.deepEqual(snap.personalReceipts[1], {id:'two'});
        assert.deepEqual(snap.businessReceipts, [{id:'shop'}]);
        assert.equal(snap.personalSummary, null);
        await page.locator('.toast-close').first().click();
        await page.evaluate(() => editor.openEdit({...old, revision:undefined}));
        assert(await submit.isDisabled());
        await page.evaluate(() => { window.server = null; });
        await review.locator('button').click();
        await review.getByText(/удалён/).waitFor();
        assert(await submit.isDisabled());
        await page.evaluate(() => { window.server = latest; window.failure = 'network'; editor.openEdit(latest); });
        await page.locator('#modal-file-input').setInputFiles(file);
        await page.locator('#modal-files-list').getByText('draft.pdf').first().waitFor();
        await submit.click();
        await page.waitForFunction(() => saved.length === 3 && !document.querySelector('#upload-receipt-form [type=submit]').disabled);
        assert.equal(await page.evaluate(() => removed.length), 1);
        await page.locator('.toast.warning .toast-close').click();
        // A stale preflight prevents uploading another file and the RPC entirely.
        await page.evaluate(() => { window.server = { ...latest, revision: 3 }; });
        await submit.click();
        await review.waitFor();
        assert.equal(await page.evaluate(() => saved.length), 3);
        assert.equal(await page.evaluate(() => removed.length), 1);
        // Starting a new upload must clear edit state.
        await page.evaluate(() => { window.failure = null; editor.open(); });
        await title.fill('New');
        await page.locator('#upload-receipt-store').fill('Store');
        await page.locator('#upload-receipt-amount').fill('12');
        await page.locator('#upload-receipt-date').evaluate(el => { el.value = '2025-01-02'; });
        await page.locator('#modal-file-input').setInputFiles(file);
        await page.locator('#modal-files-list').getByText('draft.pdf').first().waitFor();
        await submit.click();
        await page.waitForFunction(() => saved.length === 4);
        const created = await page.evaluate(() => saved[3]);
        assert.equal(created.p_receipt_id, null);
        assert(!('expected_revision' in created.p_receipt));
        assert.deepEqual(errors, []);
        await page.close();
        console.log('PASS receipt edit', width);
    }
} finally {
    await browser.close();
}
