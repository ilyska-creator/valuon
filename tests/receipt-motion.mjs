import assert from 'node:assert/strict';
import { animateInspectorDrum, cancelInspectorDrum } from '../js/ui-effects.js';

const drawerBody = { style: {}, scrollTop: 100, offsetHeight: 200 };
let renders = 0;
const render = () => { renders++; };

animateInspectorDrum(drawerBody, 1, render);
assert.equal(drawerBody.style.opacity, '0');
cancelInspectorDrum(drawerBody);
await new Promise(resolve => setTimeout(resolve, 130));
assert.equal(renders, 0);
assert.equal(drawerBody.style.opacity, '');

await new Promise(resolve => animateInspectorDrum(drawerBody, -1, () => {
    render();
    resolve();
}));
assert.equal(renders, 1);
assert.equal(drawerBody.scrollTop, 0);
assert.match(drawerBody.style.transition, /220ms/);
cancelInspectorDrum(drawerBody);
assert.equal(drawerBody.style.transition, '');

globalThis.window = { matchMedia: () => ({ matches: true }) };
animateInspectorDrum(drawerBody, 1, render);
assert.equal(renders, 2);
assert.equal(drawerBody.style.transform, '');
