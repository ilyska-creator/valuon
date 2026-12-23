import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import vm from 'node:vm';

const origin = 'https://valuon.test';
const handlers = {};
const saved = new Map([['/dashboard', 'dashboard'], ['/offline.html', 'offline']]);
let activated = false;
let shell;
let fail = true;
const cache = {
    async addAll(urls) {
        shell = Array.from(urls);
        if (fail) throw Error('interrupted');
    },
    async add(url) {
        if (url === '/repair-shops') throw Error('optional page missing');
    },
    async match(req) { return saved.get(req.url); },
    async put(key, value) { saved.set(key, value); }
};
const context = {
    URL, Response, AbortController, clearTimeout,
    setTimeout: fn => setTimeout(fn, 1),
    self: {
        location: { origin },
        addEventListener(type, cb) { handlers[type] = cb; },
        skipWaiting() { activated = true; }
    },
    caches: {
        async open() { return cache; },
        async match(key) { return saved.get(key); }
    },
    fetch: async () => { throw Error('offline'); }
};
vm.runInNewContext(readFileSync('sw.js', 'utf8'), context);
function install() {
    let promise;
    handlers.install({ waitUntil(p) { promise = p; } });
    return promise;
}
await assert.rejects(install(), /interrupted/);
assert.equal(activated, false);
fail = false;
await install();
assert.equal(activated, true);
assert.equal(shell.length, new Set(shell).size);
for (const path of shell) {
    if (path.startsWith('https:')) continue;
    const file = path === '/dashboard' ? 'dashboard.html' : path.slice(1).split('?')[0];
    assert.ok(existsSync(file), file);
    if (!/\.(js|html)$/.test(file)) continue;
    const body = readFileSync(file, 'utf8');
    for (const [, ref] of body.matchAll(/(?:from\s+|src=|href=)['"]([^'"]+\.(?:css|js)\?v=\d+|https:\/\/cdn\.jsdelivr\.net\/npm\/[^'"]+\+esm)['"]/g)) {
        const url = new URL(ref, origin + path);
        const key = url.origin === origin ? url.pathname + url.search : url.href;
        assert.ok(shell.includes(key), file + ' needs ' + key);
    }
}
function request(path, mode = 'navigate', method = 'GET') {
    let response;
    const url = new URL(path, origin).href;
    handlers.fetch({request: { url, method, mode }, respondWith(p) { response = p; }});
    return response;
}
assert.equal(await request('/dashboard.html?highlight=123'), 'dashboard');
assert.equal(await request('/login'), 'offline');
assert.equal(request('/dashboard', 'navigate', 'POST'), undefined);
assert.equal(request('https://example.supabase.co/rest/v1/receipts', 'cors'), undefined);
for (const url of shell.filter(path => path.startsWith('https:'))) {
    saved.set(url, 'cdn');
    assert.equal(await request(url, 'cors'), 'cdn');
}
context.fetch = async () => ({status:503});
assert.equal(await request('/dashboard'), 'dashboard');
assert.equal((await request('/login')).status, 503);
context.fetch = async () => ({status:404});
assert.equal((await request('/dashboard')).status, 404);
context.fetch = (_, {signal}) => new Promise((_, reject) => signal.addEventListener('abort', reject));
assert.equal(await request('/dashboard'), 'dashboard');
console.log('PWA shell and network fallback passed:', shell.length, 'resources');
