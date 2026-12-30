import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
    resolveRevokedLocationWarning,
    shouldVerifyAccessOnIssueError,
    verifyShopAccessFromContext,
} from '../js/receipt-issue-utils.js';
import { classifyQuickPosIssueOutcome } from '../js/quick-pos-pending.js';

// 1. shouldVerifyAccessOnIssueError: triggers on 404 / shop_not_found / staff_access_revoked / location_access_revoked / location_archived
assert.equal(shouldVerifyAccessOnIssueError(404, 'shop_not_found'), true);
assert.equal(shouldVerifyAccessOnIssueError(404, null), true);
assert.equal(shouldVerifyAccessOnIssueError(403, 'staff_access_revoked'), true);
assert.equal(shouldVerifyAccessOnIssueError(403, 'location_access_revoked'), true);
assert.equal(shouldVerifyAccessOnIssueError(400, 'location_archived'), true);
assert.equal(shouldVerifyAccessOnIssueError(400, 'validation_failed'), false);
assert.equal(shouldVerifyAccessOnIssueError(409, 'issue_conflict'), false);
assert.equal(shouldVerifyAccessOnIssueError(500, 'db_error'), false);

// 2. 4.2.84: Branch B revoked while Branch A remains accessible
{
    let rpcCalls = 0;
    const mockClient = {
        async rpc(name) {
            assert.equal(name, 'get_my_business_context');
            rpcCalls += 1;
            return {
                data: {
                    memberships: [{
                        shop: { id: 'shop-1', shop_name: 'Shop 1' },
                        role: 'cashier',
                        locations: [
                            { id: 'loc-a', name: 'Branch A', archived_at: null },
                        ],
                    }],
                    pending_invites: [],
                },
                error: null,
            };
        },
    };
    const res = await verifyShopAccessFromContext(mockClient, 'shop-1', 'loc-b');
    assert.equal(rpcCalls, 1);
    assert.equal(res.ok, true);
    assert.equal(res.status, 'location_revoked');
    assert.equal(res.hasLocationAccess, false);
    assert.deepEqual(res.activeLocations.map((l) => l.id), ['loc-a']);
}

// 3. 4.2.84: Archived location excluded from activeLocations
{
    const mockClient = {
        async rpc() {
            return {
                data: {
                    memberships: [{
                        shop: { id: 'shop-1', shop_name: 'Shop 1' },
                        role: 'cashier',
                        locations: [
                            { id: 'loc-a', name: 'Branch A', archived_at: null },
                            { id: 'loc-b', name: 'Branch B', archived_at: '2026-12-30T10:00:00Z' },
                        ],
                    }],
                    pending_invites: [],
                },
                error: null,
            };
        },
    };
    const res = await verifyShopAccessFromContext(mockClient, 'shop-1', 'loc-b');
    assert.equal(res.ok, true);
    assert.equal(res.status, 'location_revoked');
    assert.deepEqual(res.activeLocations.map((l) => l.id), ['loc-a']);
}

// 4. 4.2.85: Suspended cashier -> get_my_business_context excludes shop-1 -> status: 'access_revoked'
{
    const mockClient = {
        async rpc(name) {
            assert.equal(name, 'get_my_business_context');
            return {
                data: { memberships: [], pending_invites: [] },
                error: null,
            };
        },
    };
    const res = await verifyShopAccessFromContext(mockClient, 'shop-1', 'loc-a');
    assert.equal(res.ok, true);
    assert.equal(res.status, 'access_revoked');
    assert.equal(res.membership, null);
    assert.deepEqual(res.activeLocations, []);
}

// 5. 4.2.85: 404 shop_not_found is NOT proof of revocation when get_my_business_context still shows active access
{
    const mockClient = {
        async rpc() {
            return {
                data: {
                    memberships: [{
                        shop: { id: 'shop-1', shop_name: 'Shop 1' },
                        role: 'cashier',
                        locations: [
                            { id: 'loc-a', name: 'Branch A', archived_at: null },
                        ],
                    }],
                    pending_invites: [],
                },
                error: null,
            };
        },
    };
    const res = await verifyShopAccessFromContext(mockClient, 'shop-1', 'loc-a');
    assert.equal(res.ok, true);
    assert.equal(res.status, 'active');
    assert.equal(res.hasLocationAccess, true);
}

// 6. 4.2.85: Failed get_my_business_context (network/RPC error) returns check_failed, never access_revoked
{
    const errorClient = {
        async rpc() {
            return { data: null, error: { message: 'Failed to fetch' } };
        },
    };
    const res1 = await verifyShopAccessFromContext(errorClient, 'shop-1', 'loc-a');
    assert.equal(res1.ok, false);
    assert.equal(res1.status, 'check_failed');

    const throwingClient = {
        async rpc() {
            throw new Error('NetworkError');
        },
    };
    const res2 = await verifyShopAccessFromContext(throwingClient, 'shop-1', 'loc-a');
    assert.equal(res2.ok, false);
    assert.equal(res2.status, 'check_failed');
}

// 7. Pending recovery after network drop is preserved on retry (hadPriorPending: true)
{
    const retry404 = classifyQuickPosIssueOutcome({
        data: null,
        error: { message: 'shop_not_found' },
        status: 404,
        code: 'shop_not_found',
        hadPriorPending: true,
    });
    assert.equal(retry404.outcome, 'unknown', '404 on a retry with prior pending must remain unknown to protect recovery');

    const retry403 = classifyQuickPosIssueOutcome({
        data: null,
        error: { message: 'location_access_revoked' },
        status: 403,
        code: 'location_access_revoked',
        hadPriorPending: true,
    });
    assert.equal(retry403.outcome, 'unknown', '403 on a retry with prior pending must remain unknown to protect recovery');
}

// 8. Integration guards across Quick POS, regular cashier, panel, HTML, and all 6 locales
const qposSrc = readFileSync('js/business-quick-pos.js', 'utf8');
assert.match(qposSrc, /if \(revokedLocationState\) return null;/, '4.2.84: getEffectiveLocationId must return null when location is revoked so items are never auto-transferred');
assert.match(qposSrc, /isAccessBlocked\(\)/, '4.2.84/4.2.85: Quick POS must block preview/issuing while location is revoked or access check failed');
assert.match(qposSrc, /verifyAndSyncBusinessAccess\(/, '4.2.84/4.2.85: Quick POS must verify live context after access/404 refusal');
assert.match(qposSrc, /codeStr === 'shop_not_found'[\s\S]{0,160}issue_shop_not_found/, '4.2.85: Quick POS must localize shop_not_found instead of showing raw error code');

const cashierSrc = readFileSync('js/business-cashier.js', 'utf8');
assert.match(cashierSrc, /shouldVerifyAccessOnIssueError\(status, resolvedCode\)/, '4.2.85: regular cashier must verify live context on 404/access errors');
assert.match(cashierSrc, /verifyAndSyncBusinessAccess\(/, '4.2.85: regular cashier must call verifyAndSyncBusinessAccess');
assert.match(cashierSrc, /return \{ toggleModal, forceClose \};/, '4.2.85: regular cashier must expose forceClose for closing on access revocation');

const panelSrc = readFileSync('js/business-panel.js', 'utf8');
assert.match(panelSrc, /async function verifyAndSyncBusinessAccess\(/, '4.2.84/4.2.85: business-panel must define verifyAndSyncBusinessAccess');
assert.match(panelSrc, /cashierAccessBlocked/, '4.2.85: business-panel must disable regular cashier submit when access check failed');

const htmlSrc = readFileSync('business.html', 'utf8');
assert.match(htmlSrc, /id="qpos-access-warning"/, '4.2.84/4.2.85: business.html must include Quick POS access warning banner');
assert.match(htmlSrc, /id="issue-receipt-access-warning"/, '4.2.85: business.html must include regular cashier access warning banner');

const requiredKeys = [
    'biz_access_suspended_or_revoked',
    'biz_access_check_failed',
    'biz_retry_access_check_btn',
    'qpos_loc_revoked_blocked',
    'qpos_loc_revoked_blocked_unnamed',
    'qpos_loc_archived_blocked',
    'qpos_loc_archived_blocked_unnamed',
    'qpos_loc_unavailable_none',
    'qpos_loc_unavailable_none_unnamed',
    'qpos_clear_cart_btn',
    'qpos_loc_unavailable_pill',
];
for (const lang of ['en', 'ru', 'de', 'es', 'et', 'fr']) {
    const dict = JSON.parse(readFileSync(`i18n/${lang}/business.json`, 'utf8'));
    for (const key of requiredKeys) {
        assert.ok(dict[key], `${lang}/business.json missing ${key}`);
    }
}

// 9. 4.2.86: preserve location name across temporary get_my_business_context failure -> retry,
// and fall back cleanly to "Доступ к выбранной точке отозван..." when location name is unknown.
{
    assert.deepEqual(
        resolveRevokedLocationWarning({ name: 'Branch B', reason: 'revoked', hasAvailableLocations: true }),
        { key: 'qpos_loc_revoked_blocked', params: { name: 'Branch B' } }
    );
    assert.deepEqual(
        resolveRevokedLocationWarning({ name: '', reason: 'revoked', hasAvailableLocations: true }),
        { key: 'qpos_loc_revoked_blocked_unnamed', params: null }
    );
    assert.deepEqual(
        resolveRevokedLocationWarning({ name: '   ', reason: 'archived', hasAvailableLocations: true }),
        { key: 'qpos_loc_archived_blocked_unnamed', params: null }
    );
    assert.deepEqual(
        resolveRevokedLocationWarning({ name: '', reason: 'revoked', hasAvailableLocations: false }),
        { key: 'qpos_loc_unavailable_none_unnamed', params: null }
    );
    const ruDict = JSON.parse(readFileSync('i18n/ru/business.json', 'utf8'));
    assert.ok(
        ruDict.qpos_loc_revoked_blocked_unnamed.startsWith('Доступ к выбранной точке отозван'),
        '4.2.86: unnamed Russian revoked location message must start with «Доступ к выбранной точке отозван»'
    );
    assert.match(qposSrc, /locationName:\s*snapshotLoc\?\.name \|\| ''/, '4.2.86: accessCheckFailedState must preserve snapshotLoc.name before retry');
    assert.match(qposSrc, /const targetLocName = String\([\s\S]*?accessCheckFailedState\?\.locationName[\s\S]*?panelState\.currentLocations/, '4.2.86: retry handler must capture targetLocName before verifyAndSyncBusinessAccess refreshes currentLocations');
    assert.match(qposSrc, /name:\s*targetLocName \|\| String\(revokedLocationState\?\.name \|\| ''\)\.trim\(\)/, '4.2.86: revokedLocationState must keep captured targetLocName after retry');
}

console.log('PASS cashier-access-guard.mjs');
