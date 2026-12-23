import assert from 'node:assert/strict';
import { readCursorPrefix } from '../js/read-pages.js';

const page = (ids, more) => ({
    records: ids.map(id => ({ id })),
    next: more ? { id: ids.at(-1) } : null,
});
const first = page([1, 2], true);
const fetchNext = async cursor => {
    assert.equal(cursor.id, 2);
    return page([2, 3], false);
};
const result = await readCursorPrefix(fetchNext, 4, first, first.records);
assert.deepEqual(result.records.map(r => r.id), [1, 2, 3]);
assert.equal(first.records.length, 2);
assert.equal((await readCursorPrefix(assert.fail, 2, first, first.records)).records, first.records);
assert.equal((await readCursorPrefix(assert.fail, 10, result.page, result.records)).records.length, 3);
await assert.rejects(readCursorPrefix(async () => first, 3), /Repeated receipt cursor/);
await assert.rejects(readCursorPrefix(async () => { throw Error('offline'); }, 4, first, first.records), /offline/);
assert.equal(first.records.length, 2);

const a = Array.from({ length: 10000 }, (_, i) => i * 2);
const b = [1, 3, 5, 333, 777];
const prefix = (ids, target) => readCursorPrefix(async cursor => {
    const start = cursor ? ids.indexOf(cursor.id) + 1 : 0;
    return page(ids.slice(start, start + 20), start + 20 < ids.length);
}, target);
for (const n of [20, 40, 100, 10000]) {
    const [left, right] = await Promise.all([prefix(a, n), prefix(b, n)]);
    const sort = (x, y) => x - y;
    const merged = left.records.concat(right.records).map(r => r.id).sort(sort).slice(0, n);
    assert.deepEqual(merged, a.concat(b).sort(sort).slice(0, n));
}
console.log('Receipt pagination passed');
