import assert from 'node:assert/strict';
import { lazyPanel } from '../js/lazy-panel.js';

let loads = 0;
let instances = 0;
let shop = 'initial';
const actions = [];
const panel = lazyPanel(async () => {
    loads++;
    return {
        createPanel({ getShop }) {
            instances++;
            return { open: id => actions.push([getShop(), id]) };
        }
    };
}, () => ({ getShop: () => shop }));

assert.equal(panel.current, undefined);
assert.equal(loads, 0);
await Promise.all([panel.preload(), panel.preload()]);
assert.equal(loads, 1);
assert.equal(instances, 0);
await Promise.all([
    panel.prepare(),
    panel.run(api => api.open(1)),
    panel.run(api => api.open(2)),
]);
shop = 'updated';
await panel.run(api => api.open(3));
assert.equal(loads, 1);
assert.equal(instances, 1);
assert.deepEqual(actions, [['initial', 2], ['updated', 3]]);

let finishLoad;
const delayed = lazyPanel(() => new Promise(resolve => {
    finishLoad = resolve;
}), () => ({}));
const abandoned = delayed.run(() => actions.push('abandoned'));
await Promise.resolve();
delayed.cancelPending();
finishLoad({ createPanel: () => ({}) });
await abandoned;
await delayed.run(() => actions.push('reopened'));
assert.deepEqual(actions, [['initial', 2], ['updated', 3], 'reopened']);

let attempts = 0;
let errors = 0;
let opened = 0;
globalThis.location = { hostname: 'localhost' };
globalThis.window = { t: key => key, showToast: () => errors++ };
const retry = lazyPanel(async () => {
    if (++attempts <= 2) throw new Error('test load failure');
    return { createPanel: () => ({ open: () => opened++ }) };
}, () => ({}));
const originalError = console.error;
try {
    console.error = () => {};
    await retry.preload();
    assert.equal(opened, 0);
    assert.equal(errors, 0);
    await retry.run(api => api.open());
    assert.equal(opened, 0);
    assert.equal(errors, 1);
    await retry.run(api => api.open());
    assert.equal(opened, 1);
} finally {
    console.error = originalError;
}
