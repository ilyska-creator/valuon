import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const source = readFileSync('js/receipts.js', 'utf8');
const start = source.indexOf('async function openPassReceipt(');
const events = [];
const receipt = { id: 'new', receipt_items: [{ item_name: 'Headphones' }] };
const context = {
    currentClient: {}, currentUserId: 'owner', currentUserEmail: null,
    openDirectReceipt: null, lastBusinessReceipts: [],
    async ensureReceiptsLoaded() {
        events.push('init');
        context.openDirectReceipt = (row, kind) => events.push([row, kind]);
    },
    async fetchSingleReceipt(client, user, email, id, kind) {
        events.push([user, id, kind]);
        return { data: id === receipt.id ? receipt : null };
    },
    document: {
        querySelector: () => ({ click: () => events.push('nav') }),
        getElementById: () => ({ classList: { contains: cls => cls === 'is-open' } }),
    },
};
const open = vm.runInNewContext('(' + source.slice(start, source.indexOf('\n}', start) + 2) + ')', context);
const controller = new AbortController();
assert.equal(await open('new', controller.signal), true);
assert.deepEqual(events, ['init', ['owner', 'new', 'business'], 'nav', [receipt, 'business']]);
events.length = 0;
context.lastBusinessReceipts = [receipt];
assert.equal(await open('new', controller.signal), true);
assert.deepEqual(events, ['nav', [receipt, 'business']]);
events.length = 0;
assert.equal(await open('missing', controller.signal), false);
assert.deepEqual(events, [['owner', 'missing', 'business']]);
events.length = 0;
context.lastBusinessReceipts = [];
const pending = open('new', controller.signal);
controller.abort();
assert.equal(await pending, false);
assert.deepEqual(events, [['owner', 'new', 'business']]);
