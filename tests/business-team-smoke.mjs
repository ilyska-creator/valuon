import assert from 'node:assert/strict';

function makeClassList(initial = []) {
    const set = new Set(initial);
    return {
        add: (...c) => c.forEach((x) => set.add(x)),
        remove: (...c) => c.forEach((x) => set.delete(x)),
        toggle: (c, force) => {
            if (force === undefined) {
                if (set.has(c)) { set.delete(c); return false; }
                set.add(c); return true;
            }
            if (force) set.add(c); else set.delete(c);
            return Boolean(force);
        },
        contains: (c) => set.has(c),
    };
}

function makeEl(id = '', extra = {}) {
    const attrs = new Map();
    const listeners = new Map();
    const el = {
        id,
        value: '',
        checked: false,
        disabled: false,
        hidden: false,
        inert: false,
        innerHTML: '',
        textContent: '',
        dataset: extra.dataset || {},
        style: { setProperty: () => {}, removeProperty: () => {} },
        classList: makeClassList(extra.classes || []),
        children: [],
        get options() { return el.children; },
        appendChild: (c) => { el.children.push(c); return c; },
        replaceChildren: (...c) => { el.children = [...c]; },
        get offsetWidth() { return 100; },
        getBoundingClientRect: () => ({ left: 0, width: 80, top: 0, height: 32 }),
        setAttribute: (k, v) => attrs.set(k, String(v)),
        getAttribute: (k) => attrs.get(k) ?? null,
        hasAttribute: (k) => attrs.has(k),
        removeAttribute: (k) => attrs.delete(k),
        addEventListener: (ev, fn) => {
            if (!listeners.has(ev)) listeners.set(ev, []);
            listeners.get(ev).push(fn);
        },
        querySelector: (sel) => (extra.querySelector ? extra.querySelector(sel) : null),
        querySelectorAll: (sel) => (extra.querySelectorAll ? extra.querySelectorAll(sel) : []),
        focus: () => {},
        reset: () => { el.value = ''; },
        scrollIntoView: () => {},
        ...extra,
    };
    return el;
}

const byId = new Map();
const mgrOptEl = makeEl('mgr-opt', { dataset: { roleOpt: 'manager' } });
const cashierRadio = makeEl('r-cashier', { value: 'cashier', checked: true });
const mgrRadio = makeEl('r-manager', { value: 'manager', checked: false });
const roleGroup = makeEl('team-invite-role-group', {
    querySelector: (sel) => (sel.includes('manager') ? mgrOptEl : null),
    querySelectorAll: () => [cashierRadio, mgrRadio],
});

const ids = [
    'shop-team-modal', 'close-team-modal', 'team-tabs', 'team-tab-indicator',
    'team-panel-staff', 'team-panel-locations', 'team-panel-audit',
    'team-toggle-invite-btn', 'team-invite-collapse', 'team-invites-count',
    'team-invite-form', 'team-invite-email', 'team-invite-email-paste',
    'team-invite-name', 'team-invite-all-locs-collapse', 'team-invite-all-locs-wrap',
    'team-invite-all-locs', 'team-invite-locs-collapse', 'team-invite-locs-list',
    'team-invite-submit-btn', 'team-invite-submit-label', 'team-invite-link-box',
    'team-invite-link-input', 'team-invite-link-copy-btn', 'team-invites-list',
    'team-members-count', 'team-members-list', 'team-toggle-loc-btn',
    'team-loc-collapse', 'team-locations-count', 'team-location-form',
    'team-loc-id', 'team-loc-name', 'team-loc-prefix', 'team-loc-address',
    'team-loc-phone-country', 'team-loc-phone', 'team-loc-phone-clear',
    'team-loc-email', 'team-loc-email-clear', 'team-loc-submit-btn',
    'team-loc-submit-label', 'team-loc-cancel-edit-btn', 'team-loc-orphan-alert',
    'team-locations-list', 'team-audit-list',
];
ids.forEach((id) => byId.set(id, makeEl(id, { classes: id === 'shop-team-modal' ? ['is-hidden'] : [] })));
byId.set('team-invite-role-group', roleGroup);
byId.get('shop-team-modal').querySelector = () => null;
byId.get('shop-team-modal').querySelectorAll = () => [];

globalThis.window = {
    addEventListener: () => {},
    showToast: () => {},
    location: { origin: 'https://valuon.online' },
    getValuonLang: () => 'en',
};
globalThis.document = {
    getElementById: (id) => byId.get(id) || null,
    querySelector: () => null,
    querySelectorAll: () => [],
    addEventListener: () => {},
    removeEventListener: () => {},
    createElement: (tag) => makeEl(tag),
    head: makeEl('head'),
    body: makeEl('body'),
    documentElement: makeEl('html'),
};
globalThis.requestAnimationFrame = (fn) => { fn(); return 0; };
globalThis.MutationObserver = class { observe() {} disconnect() {} };

const { createPanel } = await import('../js/business-team.js');

let currentRole = 'owner';
let currentShop = { id: 'shop-1', shop_name: 'Shop A', contact_email: 'a@test.local', contact_phone: '+44123' };

const mockClient = {
    rpc: async (name) => {
        assert.equal(name, 'get_shop_team_and_locations');
        if (currentRole === 'owner') {
            return {
                data: {
                    role: 'owner',
                    locations: [{ id: 'loc-1', name: 'London', archived_at: null, is_default: true }],
                    members: [
                        { id: 'm-1', role: 'owner', display_name: 'Owner', status: 'active', all_locations: true, location_ids: [] },
                        { id: 'm-2', role: 'cashier', display_name: 'James', status: 'suspended', all_locations: false, location_ids: ['loc-1'], can_manage: true },
                    ],
                    invites: [],
                    audit_log: [],
                },
                error: null,
            };
        }
        return {
            data: {
                role: 'manager',
                locations: [{ id: 'loc-1', name: 'London', archived_at: null, is_default: true }],
                members: [
                    { id: 'm-2', role: 'cashier', display_name: 'James', status: 'active', all_locations: false, location_ids: ['loc-1'], can_manage: false },
                ],
                invites: [],
                audit_log: [],
            },
            error: null,
        };
    },
};

const panelState = {
    get currentShop() { return currentShop; },
    get currentRole() { return currentRole; },
};

const team = createPanel({
    panelState,
    syncBodyModalLock: () => {},
    client: mockClient,
    bizLang: () => 'en',
    refreshBusinessContext: async () => {},
});

// 1. Owner opens Team & Locations without throwing ReferenceError
await team.open('staff');
assert.equal(mgrOptEl.classList.contains('is-hidden'), false, 'Owner should see Manager role option');
assert.equal(mgrRadio.disabled, false, 'Owner should be able to pick Manager role');
// Suspended James must NOT be counted as active employee (only active Owner counts = 1)
assert.ok(byId.get('team-locations-list').innerHTML.includes('1 employee'), 'Suspended cashier must not inflate active count');

// 2. Switch business & reset state without throwing ReferenceError
byId.get('team-invite-email').value = 'old@shop.local';
byId.get('team-invite-name').value = 'Old Name';
currentShop = { id: 'shop-2', shop_name: 'Shop B', contact_email: 'b@test.local', contact_phone: '' };
currentRole = 'manager';
team.resetForShopSwitch();
assert.equal(byId.get('team-invite-email').value, '', 'Invite email must reset on shop switch');
assert.equal(byId.get('team-invite-name').value, '', 'Invite name must reset on shop switch');

// 3. Manager opens Team: Manager role option hidden & disabled, multi-branch cashier has no Edit button
await team.open('staff');
assert.equal(mgrOptEl.classList.contains('is-hidden'), true, 'Manager must not see Manager role option');
assert.equal(mgrOptEl.hidden, true, 'Manager role option must have hidden=true');
assert.equal(mgrRadio.disabled, true, 'Manager role radio must be disabled for managers');
assert.equal(byId.get('team-members-list').innerHTML.includes('team-edit-member-btn'), false, 'can_manage=false must hide Edit button');
