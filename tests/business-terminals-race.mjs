import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// Regression tests for F15: latest-request-wins protection in loadTerminals()
// and loadInitialCashierTerminals() in js/business-panel.js.
// Executes the REAL function implementations extracted directly from js/business-panel.js
// with controllable Promises (no copied logic).

const panelSrc = readFileSync(new URL('../js/business-panel.js', import.meta.url), 'utf8');

function extractBlock(src, signature) {
    const start = src.indexOf(signature);
    assert.ok(start >= 0, `Could not find "${signature}" in js/business-panel.js`);
    const braceStart = src.indexOf('{', start);
    assert.ok(braceStart >= 0, `Could not find opening brace for "${signature}"`);
    let depth = 0;
    let inSingle = false;
    let inDouble = false;
    let inTemplate = false;
    let inLineComment = false;
    let inBlockComment = false;
    let escaped = false;
    for (let i = braceStart; i < src.length; i++) {
        const ch = src[i];
        const next = src[i + 1];
        if (inLineComment) {
            if (ch === '\n') inLineComment = false;
            continue;
        }
        if (inBlockComment) {
            if (ch === '*' && next === '/') { inBlockComment = false; i++; }
            continue;
        }
        if (inSingle) {
            if (escaped) { escaped = false; continue; }
            if (ch === '\\') { escaped = true; continue; }
            if (ch === "'") inSingle = false;
            continue;
        }
        if (inDouble) {
            if (escaped) { escaped = false; continue; }
            if (ch === '\\') { escaped = true; continue; }
            if (ch === '"') inDouble = false;
            continue;
        }
        if (inTemplate) {
            if (escaped) { escaped = false; continue; }
            if (ch === '\\') { escaped = true; continue; }
            if (ch === '`') inTemplate = false;
            continue;
        }
        if (ch === '/' && next === '/') { inLineComment = true; i++; continue; }
        if (ch === '/' && next === '*') { inBlockComment = true; i++; continue; }
        if (ch === "'") { inSingle = true; continue; }
        if (ch === '"') { inDouble = true; continue; }
        if (ch === '`') { inTemplate = true; continue; }
        if (ch === '{') depth++;
        else if (ch === '}') {
            depth--;
            if (depth === 0) return src.slice(start, i + 1);
        }
    }
    throw new Error(`Unbalanced braces for "${signature}"`);
}

function deferred() {
    let resolve;
    let reject;
    const promise = new Promise((res, rej) => {
        resolve = res;
        reject = rej;
    });
    return { promise, resolve, reject };
}

function makeFakeClassList(initial = []) {
    const set = new Set(initial);
    return {
        add: (...cls) => cls.forEach((c) => set.add(c)),
        remove: (...cls) => cls.forEach((c) => set.delete(c)),
        contains: (c) => set.has(c),
        toggle: (c, force) => {
            const next = force !== undefined ? Boolean(force) : !set.has(c);
            if (next) set.add(c);
            else set.delete(c);
            return next;
        },
    };
}

function makeFakeSelect() {
    const el = {
        disabled: false,
        value: '',
        options: [],
        style: {},
        classList: makeFakeClassList(),
        _cs: { refreshCalls: 0, refresh() { this.refreshCalls++; } },
        set innerHTML(v) {
            if (v === '') this.options = [];
        },
        appendChild(opt) {
            this.options.push(opt);
            return opt;
        },
        replaceChildren(...nodes) {
            this.options = [...nodes];
        },
    };
    return el;
}

function createRealHarness() {
    const loadTerminalsSrc = extractBlock(panelSrc, 'async function loadTerminals(shopId, preferredId)');
    const loadInitialSrc = extractBlock(panelSrc, 'function loadInitialCashierTerminals(shopId)');
    const syncSubmitSrc = extractBlock(panelSrc, 'function syncCashierSubmitState()');
    const getVisibleSrc = extractBlock(panelSrc, 'function getVisibleTerminals(locationIdOverride)');
    const renderWidgetSrc = extractBlock(panelSrc, 'function renderTerminalsWidget()');
    const renderPosSelectSrc = extractBlock(panelSrc, 'function renderPosSelect(preferredId)');
    const hasInvalidateHelper = panelSrc.includes('function invalidateTerminalsLoad()');
    const invalidateHelperSrc = hasInvalidateHelper
        ? extractBlock(panelSrc, 'function invalidateTerminalsLoad()')
        : 'function invalidateTerminalsLoad() {}';

    const pendingQueries = [];
    const loggedErrors = [];
    let widgetRenders = 0;
    let listRenders = 0;
    let posFilterRenders = 0;
    let qposRefreshes = 0;

    const fakeDocument = {
        createElement(tag) {
            return {
                tagName: tag.toUpperCase(),
                value: '',
                textContent: '',
                disabled: false,
                attrs: {},
                setAttribute(k, v) { this.attrs[k] = v; },
            };
        },
    };
    const fakeWindow = {
        t(key) { return key; },
    };
    function FakeOption(text, value) {
        return { tagName: 'OPTION', textContent: text, value: String(value ?? ''), disabled: false };
    }

    const client = {
        from(table) {
            assert.equal(table, 'pos_terminals');
            let queriedShopId = null;
            const builder = {
                select() { return builder; },
                eq(col, val) {
                    if (col === 'shop_id') queriedShopId = val;
                    return builder;
                },
                order() {
                    const d = deferred();
                    pendingQueries.push({ shopId: queriedShopId, ...d });
                    return d.promise;
                },
            };
            return builder;
        },
    };

    const submitBtn = { disabled: false };
    const posSelect = makeFakeSelect();
    const posSelectHint = { style: {} };
    const posSelectError = { classList: makeFakeClassList(['is-hidden']) };
    const posSelectErrorText = { textContent: '' };
    const posSelectRetryBtn = { style: {}, textContent: '', disabled: false };
    const posAllowWithoutLabel = { textContent: '' };
    const posAllowWithoutCb = { checked: false };
    const terminalsCountLabel = { textContent: '' };
    const terminalsModal = { classList: makeFakeClassList(['is-hidden']) };

    const quickPosPanel = {
        current: {
            refresh() { qposRefreshes++; },
        },
    };

    const factory = new Function(
        'deps',
        `
        const {
            client, submitBtn, posSelect, posSelectHint, posSelectError, posSelectErrorText,
            posSelectRetryBtn, posAllowWithoutLabel, posAllowWithoutCb, terminalsCountLabel,
            terminalsModal, quickPosPanel, loggedErrors, hooks,
            document, window, Option
        } = deps;

        const POS_EXPLICIT_NONE = '__none__';
        let businessSessionActive = true;
        let currentShop = { id: 'shop-a', shop_name: 'Shop A' };
        let activeLocationId = null;
        let currentTerminals = [];
        let terminalsLoadSeq = 0;
        let terminalsLoading = false;
        let terminalsLoadedOnce = false;
        let terminalsLoadFailed = false;
        let allowIssueWithoutTerminal = false;
        let unavailableDraftTerminalId = null;
        let cashierTerminalsReady = null;
        let cashierPosPreference = undefined;
        let cashierAccessBlocked = false;
        let cashierCurrencyBlocked = false;
        let issuingClose = false;
        let loadedDraftBaseline = null;
        let savedPosByLoc = {};

        const bizT = () => ({});
        const bizLang = () => 'en';
        const pluralRu = () => 'many';
        const terminalCountText = (n) => n === 0 ? 'No cash registers added' : n + ' cash registers';
        const getIssuingLocationId = () => activeLocationId;
        const getSavedPosTerminalId = (locId) => savedPosByLoc[String(locId || 'default')] || '';
        const logError = (ctx, err) => loggedErrors.push({ ctx, err });
        const renderTerminalsList = () => { hooks.onListRender(); };
        const renderPosFilterSelect = () => { hooks.onPosFilterRender(); };

        ${invalidateHelperSrc}
        ${syncSubmitSrc}
        ${getVisibleSrc}
        ${renderWidgetSrc}
        ${renderPosSelectSrc}
        ${loadTerminalsSrc}
        ${loadInitialSrc}

        const origRenderWidget = renderTerminalsWidget;
        renderTerminalsWidget = function wrappedWidget() {
            hooks.onWidgetRender();
            return origRenderWidget();
        };

        return {
            loadTerminals,
            loadInitialCashierTerminals,
            syncCashierSubmitState,
            renderPosSelect,
            invalidateTerminalsLoad,
            getState() {
                return {
                    businessSessionActive,
                    shopId: currentShop?.id ?? null,
                    activeLocationId,
                    currentTerminals: currentTerminals.map((t) => ({ ...t })),
                    terminalsLoadSeq,
                    terminalsLoading,
                    terminalsLoadedOnce,
                    terminalsLoadFailed,
                    allowIssueWithoutTerminal,
                    unavailableDraftTerminalId,
                    cashierTerminalsReadyActive: Boolean(cashierTerminalsReady),
                    cashierPosPreference,
                    loadedDraftBaseline: loadedDraftBaseline ? { ...loadedDraftBaseline } : null,
                    submitDisabled: submitBtn.disabled,
                    posSelectValue: posSelect.value,
                    posSelectDisabled: posSelect.disabled,
                    posSelectOptionIds: posSelect.options.map((o) => o.value),
                    posSelectErrorHidden: posSelectError.classList.contains('is-hidden'),
                    widgetText: terminalsCountLabel.textContent,
                    qposBlocked: Boolean(terminalsLoading || cashierTerminalsReady)
                        || (Boolean(terminalsLoadFailed) && !Boolean(allowIssueWithoutTerminal)),
                };
            },
            setShop(shop) { currentShop = shop; },
            setActiveLocation(locId) { activeLocationId = locId; },
            setCashierPosPreference(pref) { cashierPosPreference = pref; },
            setLoadedDraftBaseline(baseline) { loadedDraftBaseline = baseline; },
            setModalOpen(open) { terminalsModal.classList.toggle('is-hidden', !open); },
            simulateShopSwitch(nextShop) {
                currentShop = nextShop;
                invalidateTerminalsLoad();
                currentTerminals = [];
                terminalsLoadFailed = false;
                terminalsLoading = false;
                terminalsLoadedOnce = false;
                allowIssueWithoutTerminal = false;
                unavailableDraftTerminalId = null;
                cashierTerminalsReady = null;
                cashierPosPreference = undefined;
                renderTerminalsWidget();
                renderPosSelect();
                renderPosFilterSelect();
            },
            simulateLogout() {
                businessSessionActive = false;
                currentShop = null;
                invalidateTerminalsLoad();
                currentTerminals = [];
                terminalsLoadFailed = false;
                terminalsLoading = false;
                terminalsLoadedOnce = false;
                allowIssueWithoutTerminal = false;
                unavailableDraftTerminalId = null;
                cashierTerminalsReady = null;
                cashierPosPreference = undefined;
            },
            simulateArchiveTerminal(termId) {
                invalidateTerminalsLoad();
                const term = currentTerminals.find((x) => String(x.id) === String(termId));
                if (term) term.is_active = false;
                renderTerminalsWidget();
                renderTerminalsList();
                renderPosSelect();
                renderPosFilterSelect();
                syncCashierSubmitState();
                quickPosPanel.current?.refresh?.();
            },
            simulateRestoreTerminal(termId) {
                invalidateTerminalsLoad();
                const term = currentTerminals.find((x) => String(x.id) === String(termId));
                if (term) term.is_active = true;
                renderTerminalsWidget();
                renderTerminalsList();
                renderPosSelect();
                renderPosFilterSelect();
                syncCashierSubmitState();
                quickPosPanel.current?.refresh?.();
            },
        };
        `
    );

    const h = factory({
        client,
        submitBtn,
        posSelect,
        posSelectHint,
        posSelectError,
        posSelectErrorText,
        posSelectRetryBtn,
        posAllowWithoutLabel,
        posAllowWithoutCb,
        terminalsCountLabel,
        terminalsModal,
        quickPosPanel,
        loggedErrors,
        hooks: {
            onWidgetRender: () => { widgetRenders++; },
            onListRender: () => { listRenders++; },
            onPosFilterRender: () => { posFilterRenders++; },
        },
        document: fakeDocument,
        window: fakeWindow,
        Option: FakeOption,
    });

    return {
        ...h,
        pendingQueries,
        loggedErrors,
        getCounters: () => ({ widgetRenders, listRenders, posFilterRenders, qposRefreshes }),
    };
}

const term = (id, name, { is_active = true, location_id = null } = {}) => ({
    id,
    name,
    serial_number: `SN-${id}`,
    model: 'POS',
    location: null,
    location_id,
    is_active,
    created_at: '2026-12-30T00:00:00Z',
});

// Scenario 1: A launched, B launched, B succeeds, A fails with network error -> B's data preserved
{
    const h = createRealHarness();
    const pA = h.loadTerminals('shop-a');
    const pB = h.loadTerminals('shop-a');
    const [qA, qB] = h.pendingQueries;

    qB.resolve({ data: [term('t-new', 'Register B')], error: null });
    assert.equal(await pB, true);
    const countersAfterB = h.getCounters();

    qA.reject(new Error('Network timeout'));
    assert.equal(await pA, false);

    const s = h.getState();
    assert.deepEqual(s.currentTerminals.map((t) => t.id), ['t-new']);
    assert.equal(s.terminalsLoadFailed, false);
    assert.equal(s.terminalsLoading, false);
    assert.equal(s.terminalsLoadedOnce, true);
    assert.equal(s.submitDisabled, false);
    assert.equal(s.posSelectValue, 't-new');
    assert.equal(s.qposBlocked, false);
    assert.deepEqual(h.getCounters(), countersAfterB, 'Stale error A must not re-render UI or refresh Quick POS');
}

// Scenario 2: A launched, B launched, B succeeds, A resolves with old data -> B's data preserved
{
    const h = createRealHarness();
    const pA = h.loadTerminals('shop-a');
    const pB = h.loadTerminals('shop-a');
    const [qA, qB] = h.pendingQueries;

    qB.resolve({ data: [term('t-fresh', 'Fresh Register')], error: null });
    assert.equal(await pB, true);
    const countersAfterB = h.getCounters();

    qA.resolve({ data: [term('t-stale', 'Stale Register')], error: null });
    assert.equal(await pA, false);

    const s = h.getState();
    assert.deepEqual(s.currentTerminals.map((t) => t.id), ['t-fresh']);
    assert.equal(s.posSelectValue, 't-fresh');
    assert.deepEqual(h.getCounters(), countersAfterB, 'Stale success A must not re-render UI');
}

// Scenario 3: A launched, B launched, A finishes first, B still loading -> loading indicator stays active
{
    const h = createRealHarness();
    h.setModalOpen(true);
    const pA = h.loadTerminals('shop-a');
    const pB = h.loadTerminals('shop-a');
    const [qA, qB] = h.pendingQueries;

    qA.resolve({ data: [term('t-old', 'Old')], error: null });
    assert.equal(await pA, false);

    let s = h.getState();
    assert.equal(s.terminalsLoading, true, 'finally of stale request A must NOT clear terminalsLoading while B is in-flight');
    assert.equal(s.qposBlocked, true, 'Quick POS must stay blocked while B is still loading');
    assert.deepEqual(s.currentTerminals, []);

    qB.resolve({ data: [term('t-b', 'Register B')], error: null });
    assert.equal(await pB, true);

    s = h.getState();
    assert.equal(s.terminalsLoading, false);
    assert.deepEqual(s.currentTerminals.map((t) => t.id), ['t-b']);
}

// Scenario 4: A launched, B launched, B fails with error, A succeeds -> stale success A does NOT clear B's error
{
    const h = createRealHarness();
    const pA = h.loadTerminals('shop-a');
    const pB = h.loadTerminals('shop-a');
    const [qA, qB] = h.pendingQueries;

    qB.resolve({ data: null, error: new Error('503 Service Unavailable') });
    assert.equal(await pB, false);
    const countersAfterB = h.getCounters();

    qA.resolve({ data: [term('t-old', 'Stale Register')], error: null });
    assert.equal(await pA, false);

    const s = h.getState();
    assert.equal(s.terminalsLoadFailed, true);
    assert.deepEqual(s.currentTerminals, []);
    assert.equal(s.allowIssueWithoutTerminal, false);
    assert.equal(s.submitDisabled, true);
    assert.equal(s.posSelectErrorHidden, false);
    assert.equal(s.qposBlocked, true);
    assert.deepEqual(h.getCounters(), countersAfterB);
}

// Scenario 5: User switches business during load -> old data never appears in new business
{
    const h = createRealHarness();
    const pA = h.loadTerminals('shop-a');
    const [qA] = h.pendingQueries;

    h.simulateShopSwitch({ id: 'shop-b', shop_name: 'Shop B' });
    const pB = h.loadTerminals('shop-b');
    const qB = h.pendingQueries[1];

    qB.resolve({ data: [term('t-b1', 'Shop B Register')], error: null });
    assert.equal(await pB, true);

    qA.resolve({ data: [term('t-a1', 'Shop A Register')], error: null });
    assert.equal(await pA, false);

    const s = h.getState();
    assert.equal(s.shopId, 'shop-b');
    assert.deepEqual(s.currentTerminals.map((t) => t.id), ['t-b1']);
}

// Scenario 6: Business switch A -> B -> A -> late response from first A context does NOT overwrite second A context
{
    const h = createRealHarness();
    const pA1 = h.loadInitialCashierTerminals('shop-a');
    const qA1 = h.pendingQueries[0];

    h.simulateShopSwitch({ id: 'shop-b', shop_name: 'Shop B' });
    const pB = h.loadInitialCashierTerminals('shop-b');
    const qB = h.pendingQueries[1];

    h.simulateShopSwitch({ id: 'shop-a', shop_name: 'Shop A' });
    const pA2 = h.loadInitialCashierTerminals('shop-a');
    const qA2 = h.pendingQueries[2];

    qA2.resolve({ data: [term('t-a-new', 'Shop A New')], error: null });
    assert.equal(await pA2, true);

    qB.resolve({ data: [term('t-b', 'Shop B')], error: null });
    await pB;

    qA1.resolve({ data: [term('t-a-old', 'Shop A Old')], error: null });
    assert.equal(await pA1, false);

    const s = h.getState();
    assert.equal(s.shopId, 'shop-a');
    assert.deepEqual(s.currentTerminals.map((t) => t.id), ['t-a-new']);
    assert.equal(s.cashierTerminalsReadyActive, false);
    assert.equal(s.terminalsLoading, false);
}

// Scenario 7: Staff location access changes during load -> revoked location's terminal never returns
{
    const h = createRealHarness();
    h.setActiveLocation('loc-1');
    const pOld = h.loadTerminals('shop-a');
    const qOld = h.pendingQueries[0];

    // Staff loses access to loc-2; business access sync triggers fresh loadTerminals
    const pFresh = h.loadTerminals('shop-a');
    const qFresh = h.pendingQueries[1];

    qFresh.resolve({ data: [term('t-loc1', 'Branch 1 POS', { location_id: 'loc-1' })], error: null });
    assert.equal(await pFresh, true);

    qOld.resolve({
        data: [
            term('t-loc1', 'Branch 1 POS', { location_id: 'loc-1' }),
            term('t-loc2', 'Revoked Branch 2 POS', { location_id: 'loc-2' }),
        ],
        error: null,
    });
    assert.equal(await pOld, false);

    const s = h.getState();
    assert.deepEqual(s.currentTerminals.map((t) => t.id), ['t-loc1']);
}

// Scenario 8: User logs out during load -> late completion does NOT restore old state
{
    const h = createRealHarness();
    const pA = h.loadInitialCashierTerminals('shop-a');
    const qA = h.pendingQueries[0];

    h.simulateLogout();
    const countersAfterLogout = h.getCounters();

    qA.resolve({ data: [term('t-leak', 'Leaked Register')], error: null });
    assert.equal(await pA, false);

    const s = h.getState();
    assert.equal(s.businessSessionActive, false);
    assert.equal(s.shopId, null);
    assert.deepEqual(s.currentTerminals, []);
    assert.equal(s.terminalsLoadedOnce, false);
    assert.equal(s.terminalsLoading, false);
    assert.deepEqual(h.getCounters(), countersAfterLogout);
}

// Scenario 9: Consecutive network errors followed by successful retry -> UI recovers cleanly
{
    const h = createRealHarness();
    const p1 = h.loadTerminals('shop-a');
    h.pendingQueries[0].reject(new Error('Offline 1'));
    assert.equal(await p1, false);
    assert.equal(h.getState().terminalsLoadFailed, true);
    assert.equal(h.getState().submitDisabled, true);

    const p2 = h.loadTerminals('shop-a');
    h.pendingQueries[1].reject(new Error('Offline 2'));
    assert.equal(await p2, false);
    assert.equal(h.getState().terminalsLoadFailed, true);
    assert.equal(h.getState().submitDisabled, true);

    const p3 = h.loadTerminals('shop-a');
    assert.equal(h.getState().terminalsLoading, true);
    h.pendingQueries[2].resolve({ data: [term('t-ok', 'Recovered POS')], error: null });
    assert.equal(await p3, true);

    const s = h.getState();
    assert.equal(s.terminalsLoadFailed, false);
    assert.equal(s.terminalsLoading, false);
    assert.equal(s.terminalsLoadedOnce, true);
    assert.equal(s.submitDisabled, false);
    assert.equal(s.posSelectErrorHidden, true);
    assert.equal(s.posSelectValue, 't-ok');
    assert.equal(s.qposBlocked, false);
}

// Scenario 10: Three concurrent requests A, B, C finishing out of order -> only C mutates final state
{
    const h = createRealHarness();
    const pA = h.loadTerminals('shop-a');
    const pB = h.loadTerminals('shop-a');
    const pC = h.loadTerminals('shop-a');
    const [qA, qB, qC] = h.pendingQueries;

    qB.resolve({ data: [term('t-b', 'B')], error: null });
    assert.equal(await pB, false);
    assert.equal(h.getState().terminalsLoading, true, 'B finishing must not clear loading for C');
    assert.deepEqual(h.getState().currentTerminals, []);

    qC.resolve({ data: [term('t-c', 'C')], error: null });
    assert.equal(await pC, true);
    assert.equal(h.getState().terminalsLoading, false);
    assert.deepEqual(h.getState().currentTerminals.map((t) => t.id), ['t-c']);

    qA.reject(new Error('Stale A failure'));
    assert.equal(await pA, false);
    assert.equal(h.getState().terminalsLoadFailed, false);
    assert.deepEqual(h.getState().currentTerminals.map((t) => t.id), ['t-c']);
}

// Scenario 11: Requests with different preferredId -> stale request does NOT change active terminal selection
{
    const h = createRealHarness();
    const both = [term('t-1', 'Register 1'), term('t-2', 'Register 2')];
    const pA = h.loadTerminals('shop-a', 't-1');
    const pB = h.loadTerminals('shop-a', 't-2');
    const [qA, qB] = h.pendingQueries;

    qB.resolve({ data: both, error: null });
    assert.equal(await pB, true);
    assert.equal(h.getState().posSelectValue, 't-2');

    qA.resolve({ data: both, error: null });
    assert.equal(await pA, false);
    assert.equal(h.getState().posSelectValue, 't-2', 'Stale request with preferredId=t-1 must not override t-2');
}

// Scenario 12: After archiving a terminal, older loadTerminals response does NOT bring it back as active
{
    const h = createRealHarness();
    const pInit = h.loadTerminals('shop-a');
    h.pendingQueries[0].resolve({ data: [term('t-1', 'Register 1', { is_active: true })], error: null });
    assert.equal(await pInit, true);

    const pStale = h.loadTerminals('shop-a');
    const qStale = h.pendingQueries[1];

    h.simulateArchiveTerminal('t-1');
    assert.equal(h.getState().currentTerminals[0].is_active, false);

    qStale.resolve({ data: [term('t-1', 'Register 1', { is_active: true })], error: null });
    assert.equal(await pStale, false);
    assert.equal(h.getState().currentTerminals[0].is_active, false, 'Stale load must not reactivate archived terminal');
    assert.equal(h.getState().posSelectValue, '');
}

// Scenario 13: After restoring a terminal, older loadTerminals response does NOT hide it
{
    const h = createRealHarness();
    const pInit = h.loadTerminals('shop-a');
    h.pendingQueries[0].resolve({ data: [term('t-1', 'Register 1', { is_active: false })], error: null });
    assert.equal(await pInit, true);

    const pStale = h.loadTerminals('shop-a');
    const qStale = h.pendingQueries[1];

    h.simulateRestoreTerminal('t-1');
    assert.equal(h.getState().currentTerminals[0].is_active, true);
    assert.equal(h.getState().posSelectValue, 't-1');

    qStale.resolve({ data: [term('t-1', 'Register 1', { is_active: false })], error: null });
    assert.equal(await pStale, false);
    assert.equal(h.getState().currentTerminals[0].is_active, true, 'Stale load must not hide restored terminal');
    assert.equal(h.getState().posSelectValue, 't-1');
}

// Scenario 14: Current request successfully returns empty list [] -> valid empty state, NOT network error
{
    const h = createRealHarness();
    const pEmpty = h.loadTerminals('shop-a');
    h.pendingQueries[0].resolve({ data: [], error: null });
    assert.equal(await pEmpty, true);

    const s = h.getState();
    assert.deepEqual(s.currentTerminals, []);
    assert.equal(s.terminalsLoadedOnce, true);
    assert.equal(s.terminalsLoadFailed, false);
    assert.equal(s.terminalsLoading, false);
    assert.equal(s.allowIssueWithoutTerminal, false);
    assert.equal(s.submitDisabled, false);
    assert.equal(s.posSelectDisabled, false);
    assert.equal(s.posSelectErrorHidden, true);
    assert.equal(s.qposBlocked, false);
    assert.equal(s.widgetText, 'No cash registers added');
}

// Extra Scenario: Concurrent loadInitialCashierTerminals calls -> older .finally() must NOT clear
// newer cashierTerminalsReady or consume cashierPosPreference prematurely
{
    const h = createRealHarness();
    h.setCashierPosPreference('t-2');
    h.setLoadedDraftBaseline({ pos_terminal_id: '' });

    const pInit1 = h.loadInitialCashierTerminals('shop-a');
    const pInit2 = h.loadInitialCashierTerminals('shop-a');
    const [q1, q2] = h.pendingQueries;

    q1.resolve({ data: [term('t-1', 'Old 1')], error: null });
    await pInit1;
    assert.equal(h.getState().cashierTerminalsReadyActive, true, 'Older initial load must not clear newer cashierTerminalsReady');
    assert.equal(h.getState().cashierPosPreference, 't-2', 'Older initial load must not consume cashierPosPreference');
    assert.equal(h.getState().submitDisabled, true, 'Submit must stay disabled while newer initial load is in-flight');

    q2.resolve({ data: [term('t-1', 'Reg 1'), term('t-2', 'Reg 2')], error: null });
    await pInit2;
    const s = h.getState();
    assert.equal(s.cashierTerminalsReadyActive, false);
    assert.equal(s.posSelectValue, 't-2');
    assert.equal(s.loadedDraftBaseline.pos_terminal_id, 't-2');
    assert.equal(s.submitDisabled, false);
}

// Static structural guards: ensure reset/logout/mutation paths in business-panel.js invalidate in-flight loads
{
    const resetBlock = extractBlock(panelSrc, 'function resetShopTransientState()');
    assert.match(resetBlock, /invalidateTerminalsLoad\(\)|\+\+terminalsLoadSeq/, 'resetShopTransientState must invalidate in-flight terminal loads');

    const logoutIdx = panelSrc.indexOf("window.addEventListener('valuon:dashboard-session-reset'");
    assert.ok(logoutIdx > 0);
    const logoutBlock = extractBlock(panelSrc.slice(logoutIdx), '() =>');
    assert.match(logoutBlock, /invalidateTerminalsLoad\(\)|\+\+terminalsLoadSeq/, 'dashboard-session-reset must invalidate in-flight terminal loads');

    const toggleBlock = extractBlock(panelSrc, 'async function toggleTerminalActive(terminalId)');
    assert.match(toggleBlock, /invalidateTerminalsLoad\(\)|\+\+terminalsLoadSeq/, 'toggleTerminalActive must invalidate in-flight terminal loads');

    const deleteBlock = extractBlock(panelSrc, 'const handleConfirm = async () =>');
    assert.match(deleteBlock, /invalidateTerminalsLoad\(\)|\+\+terminalsLoadSeq/, 'delete/archive terminal handler must invalidate in-flight terminal loads');
}

console.log('PASS business-terminals-race.mjs (14 scenarios + initial-load race + structural guards)');
