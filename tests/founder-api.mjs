import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';

function makeFakeJwt(payload) {
    const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
    const body = Buffer.from(JSON.stringify({ ...payload, jti: crypto.randomUUID() })).toString('base64url');
    return `${header}.${body}.sig`;
}

export async function testFounderApi(db) {
    const founderId = 'f0000000-0000-4000-8000-000000000001';
    const founderUsername = 'valuon_founder_test';
    const founderEmail = 'founder-isolated@valuon.test';
    const founderPassword = 'Correct-Horse-Battery-Staple-99!';
    const pinnedFactorId = 'f1111111-1111-4111-8111-111111111111';
    const otherFactorId = 'f2222222-2222-4222-8222-222222222222';
    const validTotpCode = '482913';
    const validCaptchaToken = 'cf_turnstile_valid_token_test_12345';
    const lastSignInOptions = [];

    const buyerId = 'b0000000-0000-4000-8000-000000000002';
    const ownerId = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
    const cashierId = 'c0000000-0000-4000-8000-000000000004';
    const shopId = '50000000-0000-4000-8000-000000000005';
    const leadRepairId = '60000000-0000-4000-8000-000000000006';
    const leadNoFileId = '70000000-0000-4000-8000-000000000007';
    const leadOtherSourceId = '80000000-0000-4000-8000-000000000008';
    const leadTamperedPathId = '90000000-0000-4000-8000-000000000009';

    // Capture console output to verify no credentials/tokens/codes leak into logs
    const capturedLogs = [];
    const origLog = console.log;
    const origWarn = console.warn;
    const origError = console.error;
    const capture = (...args) => capturedLogs.push(args.map((a) => String(a)).join(' '));
    console.log = capture;
    console.warn = capture;
    console.error = capture;

    // Simulated Supabase Auth state
    const tokenRegistry = new Map();
    const userFactorsByUid = new Map();
    let listFactorsError = null;
    let signInOverrideUserId = null;
    let signOutCalls = 0;
    let adminSignOutCalls = 0;
    let signedUrlCalls = [];

    const envState = {
        VALUON_FOUNDER_USERNAME: founderUsername,
        VALUON_FOUNDER_EMAIL: founderEmail,
        VALUON_FOUNDER_USER_ID: founderId,
        VALUON_FOUNDER_TOTP_FACTOR_ID: pinnedFactorId,
        SUPABASE_URL: 'https://example.supabase.co',
        SUPABASE_ANON_KEY: 'sb_publishable_test',
        SUPABASE_SERVICE_ROLE_KEY: 'service_role_test',
    };

    function registerToken(id, email, { aal = 'aal1', amr = [{ method: 'password', timestamp: 1700000000 }], sessionId = crypto.randomUUID(), userFactors = undefined, subOverride = null } = {}) {
        const jwt = makeFakeJwt({
            sub: subOverride || id,
            email,
            aal,
            amr,
            session_id: sessionId,
            role: 'authenticated',
        });
        const userObj = { id, email };
        if (userFactors !== undefined) userObj.factors = userFactors;
        tokenRegistry.set(jwt, { user: userObj, sessionId, aal, amr });
        return { jwt, sessionId };
    }

    userFactorsByUid.set(founderId, [{ id: pinnedFactorId, factor_type: 'totp', status: 'verified' }]);
    userFactorsByUid.set(buyerId, [{ id: otherFactorId, factor_type: 'totp', status: 'verified' }]);
    userFactorsByUid.set(ownerId, [{ id: otherFactorId, factor_type: 'totp', status: 'verified' }]);
    userFactorsByUid.set(cashierId, [{ id: otherFactorId, factor_type: 'totp', status: 'verified' }]);

    await db.exec('BEGIN; ALTER TABLE auth.users DISABLE TRIGGER on_auth_user_created;');
    try {
        for (const [uid, email] of [
            [founderId, founderEmail],
            [buyerId, 'buyer@test.local'],
            [cashierId, 'cashier@test.local'],
        ]) {
            await db.query('INSERT INTO auth.users(id, email) VALUES ($1, $2) ON CONFLICT DO NOTHING', [uid, email]);
        }

        await db.query(
            `INSERT INTO public.shops(id, owner_id, shop_name, tax_id, address, contact_email, country, currency, plan)
             VALUES ($1, $2, 'Salford Mobile Lab', 'GB99887766', '1 High St', 'repair@salford.test', 'GB', 'GBP', 'pro')`,
            [shopId, ownerId],
        );

        await db.query(
            `INSERT INTO public.shop_members(shop_id, user_id, role, display_name, status)
             VALUES ($1, $2, 'cashier', 'Test Cashier', 'active')`,
            [shopId, cashierId],
        );

        await db.query(
            `INSERT INTO public.shop_leads(id, shop_name, email, notes, pricelist_path, pricelist_name, lang, source, ip_hash, status, created_at)
             VALUES
               ($1, 'Salford Repair', 'repair@salford.test', 'Please import our screen prices', $2, 'salford-prices.pdf', 'en', 'repair-shops', 'top_secret_ip_hash', 'new', now() - interval '60 days'),
               ($3, 'No File Shop', 'nofile@salford.test', 'Just a question', NULL, NULL, 'ru', 'repair-shops', 'top_secret_ip_hash_2', 'contacted', now() - interval '1 day'),
               ($4, 'Foreign Source', 'foreign@test.local', 'Other form', $5, 'other.pdf', 'en', 'other-source', 'top_secret_ip_hash_3', 'new', now()),
               ($6, 'Tampered Path Lead', 'tamper@test.local', 'Bad path', '../other-lead/evil.pdf', 'evil.pdf', 'en', 'repair-shops', 'top_secret_ip_hash_4', 'new', now())`,
            [
                leadRepairId, `${leadRepairId}/salford-prices.pdf`,
                leadNoFileId,
                leadOtherSourceId, `${leadOtherSourceId}/other.pdf`,
                leadTamperedPathId,
            ],
        );

        await db.query(
            `INSERT INTO public.business_receipts(shop_id, net_total, vat_amount, gross_total, purchase_date, created_at, currency, lifecycle_status, fiscal_hash, short_code)
             VALUES ($1, 75, 0, 75, now() - interval '10 days', now() - interval '10 days', 'GBP', 'active', 'hash_salford_1', 'SALFORD01')`,
            [shopId],
        );

        function makeMockClient(_url, _key, opts) {
            const authHeader = opts?.global?.headers?.Authorization || '';
            const bearerJwt = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : null;

            return {
                auth: {
                    async signInWithPassword({ email, password, options }) {
                        lastSignInOptions.push(options || null);
                        const tok = options?.captchaToken || '';
                        if (!tok) {
                            return { data: { user: null, session: null }, error: { message: 'captcha protection: request disallowed (no captcha_token found)', status: 400 } };
                        }
                        if (tok === 'cf_turnstile_rejected_token') {
                            return { data: { user: null, session: null }, error: { message: 'captcha verification process failed', status: 400 } };
                        }
                        if (email.toLowerCase() !== founderEmail || password !== founderPassword) {
                            return { data: { user: null, session: null }, error: { message: 'Invalid login credentials', status: 400 } };
                        }
                        const uid = signInOverrideUserId || founderId;
                        const { jwt } = registerToken(uid, email, {
                            aal: 'aal1',
                            amr: [{ method: 'password', timestamp: Math.floor(Date.now() / 1000) }],
                            userFactors: userFactorsByUid.get(uid),
                        });
                        return {
                            data: {
                                user: { id: uid, email },
                                session: {
                                    access_token: jwt,
                                    refresh_token: `rt_${crypto.randomUUID()}`,
                                    expires_at: Math.floor(Date.now() / 1000) + 3600,
                                    expires_in: 3600,
                                    token_type: 'bearer',
                                },
                            },
                            error: null,
                        };
                    },
                    async signOut() {
                        signOutCalls += 1;
                        return { error: null };
                    },
                    async getUser(jwt) {
                        const entry = tokenRegistry.get(jwt);
                        if (!entry) return { data: { user: null }, error: { message: 'invalid_jwt' } };
                        return { data: { user: entry.user }, error: null };
                    },
                    mfa: {
                        async challengeAndVerify({ factorId, code }) {
                            const entry = bearerJwt ? tokenRegistry.get(bearerJwt) : null;
                            if (!entry) return { data: null, error: { message: 'unauthorized', status: 401 } };
                            const factors = userFactorsByUid.get(entry.user.id) || [];
                            const f = factors.find((x) => x.id === factorId && x.factor_type === 'totp' && x.status === 'verified');
                            if (!f || code !== validTotpCode) {
                                return { data: null, error: { message: 'Invalid TOTP code entered', status: 422 } };
                            }
                            const { jwt: aal2Jwt } = registerToken(entry.user.id, entry.user.email, {
                                aal: 'aal2',
                                amr: [
                                    { method: 'totp', timestamp: Math.floor(Date.now() / 1000) },
                                    { method: 'password', timestamp: Math.floor(Date.now() / 1000) - 5 },
                                ],
                                sessionId: entry.sessionId,
                                userFactors: factors,
                            });
                            return {
                                data: {
                                    access_token: aal2Jwt,
                                    refresh_token: `rt_aal2_${crypto.randomUUID()}`,
                                    expires_at: Math.floor(Date.now() / 1000) + 3600,
                                    expires_in: 3600,
                                    token_type: 'bearer',
                                },
                                error: null,
                            };
                        },
                    },
                    admin: {
                        async signOut() {
                            adminSignOutCalls += 1;
                            return { error: null };
                        },
                        mfa: {
                            async listFactors({ userId }) {
                                if (listFactorsError) return { data: null, error: listFactorsError };
                                return { data: { factors: userFactorsByUid.get(userId) }, error: null };
                            },
                        },
                    },
                },
                storage: {
                    from(bucket) {
                        return {
                            async createSignedUrl(path, expiresIn, options) {
                                signedUrlCalls.push({ bucket, path, expiresIn, options });
                                return {
                                    data: { signedUrl: `https://storage.test/${bucket}/${encodeURIComponent(path)}?ttl=${expiresIn}` },
                                    error: null,
                                };
                            },
                        };
                    },
                },
                async rpc(name, args = {}) {
                    const keys = Object.keys(args);
                    const params = keys.map((k, idx) => `${k} => $${idx + 1}`);
                    const vals = keys.map((k) => args[k]);
                    try {
                        if (name === 'founder_get_lead_pricelist') {
                            const { rows } = await db.query(`SELECT * FROM public.${name}(${params.join(',')})`, vals);
                            return { data: rows, error: null };
                        }
                        const { rows } = await db.query(`SELECT public.${name}(${params.join(',')}) AS value`, vals);
                        return { data: rows[0]?.value ?? null, error: null };
                    } catch (err) {
                        return { data: null, error: { message: err.message } };
                    }
                },
            };
        }

        const corsMod = await import('../supabase/functions/_shared/cors.ts');
        const ipMod = await import('../supabase/functions/_shared/ip.ts');

        function loadEdgeHandler(filePath) {
            let fn;
            const runtime = {
                env: { get: (name) => envState[name] || '' },
                serve(h) { fn = h; },
            };
            const source = readFileSync(filePath, 'utf8').replace(/^import[\s\S]*?;\s*$/gm, '');
            const bindings = { Deno: runtime, createClient: makeMockClient, ...corsMod, ...ipMod };
            globalThis.Deno = runtime;
            new Function(...Object.keys(bindings), stripTypeScriptTypes(source))(...Object.values(bindings));
            return fn;
        }

        const loginHandler = loadEdgeHandler('supabase/functions/founder-login/index.ts');
        const apiHandler = loadEdgeHandler('supabase/functions/founder-api/index.ts');

        async function callLogin(body, { method = 'POST', ip = '198.51.100.10', origin = 'https://valuon.online' } = {}) {
            const res = await loginHandler(new Request('https://example.supabase.co/functions/v1/founder-login', {
                method,
                headers: {
                    'Content-Type': 'application/json',
                    Origin: origin,
                    'x-forwarded-for': ip,
                },
                body: method === 'POST' ? JSON.stringify(body) : undefined,
            }));
            const text = await res.text();
            const data = text ? JSON.parse(text) : null;
            return { status: res.status, headers: res.headers, data, raw: text };
        }

        async function callApi(token, body, { method = 'POST', ip = '198.51.100.10', origin = 'https://valuon.online' } = {}) {
            const headers = { 'Content-Type': 'application/json', Origin: origin, 'x-forwarded-for': ip };
            if (token !== null) headers.Authorization = `Bearer ${token}`;
            const res = await apiHandler(new Request('https://example.supabase.co/functions/v1/founder-api', {
                method,
                headers,
                body: method === 'POST' ? JSON.stringify(body) : undefined,
            }));
            const text = await res.text();
            const data = text ? JSON.parse(text) : null;
            return { status: res.status, headers: res.headers, data, raw: text };
        }

        // --- TEST 1: CORS & HTTP method guards on founder-login ---
        const rOpt = await callLogin(null, { method: 'OPTIONS', origin: 'https://evil.example' });
        assert.equal(rOpt.status, 204);
        assert.equal(rOpt.headers.get('access-control-allow-origin'), 'https://valuon.online');
        assert.equal((await callLogin(null, { method: 'GET' })).status, 405);

        // --- TEST 2: Missing any of the 4 server secrets -> fail closed ---
        for (const secretKey of [
            'VALUON_FOUNDER_USERNAME',
            'VALUON_FOUNDER_EMAIL',
            'VALUON_FOUNDER_USER_ID',
            'VALUON_FOUNDER_TOTP_FACTOR_ID',
        ]) {
            const prev = envState[secretKey];
            envState[secretKey] = '';
            const rMiss = await callLogin({ username: founderUsername, password: founderPassword }, { ip: '198.51.100.11' });
            assert.equal(rMiss.status, 503, `Missing ${secretKey} must fail closed in founder-login`);
            envState[secretKey] = prev;
        }

        // --- TEST 2b: Missing or rejected Turnstile captchaToken -> 400 captcha_failed ---
        const rNoCaptcha = await callLogin({ username: founderUsername, password: founderPassword }, { ip: '198.51.100.18' });
        assert.equal(rNoCaptcha.status, 400);
        assert.deepEqual(rNoCaptcha.data, { error: 'captcha_failed' });

        const rBadCaptcha = await callLogin({ username: founderUsername, password: founderPassword, captchaToken: 'cf_turnstile_rejected_token' }, { ip: '198.51.100.19' });
        assert.equal(rBadCaptcha.status, 400);
        assert.deepEqual(rBadCaptcha.data, { error: 'captcha_failed' });

        // --- TEST 3: Wrong username and wrong password return identical error ---
        const rWrongUser = await callLogin({ username: 'wrong_user', password: founderPassword, captchaToken: validCaptchaToken }, { ip: '198.51.100.12' });
        const rWrongPass = await callLogin({ username: founderUsername, password: 'WrongPassword123!', captchaToken: validCaptchaToken }, { ip: '198.51.100.13' });
        assert.equal(rWrongUser.status, 401);
        assert.equal(rWrongPass.status, 401);
        assert.deepEqual(rWrongUser.data, { error: 'invalid_credentials' });
        assert.deepEqual(rWrongPass.data, { error: 'invalid_credentials' });
        assert.match(rWrongUser.headers.get('cache-control') || '', /no-store/);
        assert.equal(rWrongUser.raw.includes(founderEmail), false);

        // --- TEST 4: UUID mismatch on signInWithPassword -> no session returned & stray session revoked ---
        signInOverrideUserId = buyerId;
        signOutCalls = 0;
        adminSignOutCalls = 0;
        const rUuidMismatch = await callLogin({ username: founderUsername, password: founderPassword, captchaToken: validCaptchaToken }, { ip: '198.51.100.14' });
        signInOverrideUserId = null;
        assert.equal(rUuidMismatch.status, 401);
        assert.deepEqual(rUuidMismatch.data, { error: 'invalid_credentials' });
        assert.equal(rUuidMismatch.data.session, undefined);
        assert.ok(signOutCalls >= 1 || adminSignOutCalls >= 1, 'Stray session must be revoked on UUID mismatch');

        // --- TEST 5: Full happy path: username+password+captchaToken -> aal1 -> verify_totp (wrong then right) -> aal2 access ---
        const rLoginOk = await callLogin({ username: founderUsername, password: founderPassword, captchaToken: validCaptchaToken }, { ip: '198.51.100.15' });
        assert.equal(rLoginOk.status, 200);
        assert.equal(lastSignInOptions[lastSignInOptions.length - 1]?.captchaToken, validCaptchaToken, 'founder-login must forward captchaToken to signInWithPassword');
        assert.ok(rLoginOk.data.session?.access_token);
        assert.ok(rLoginOk.data.session?.refresh_token);
        assert.equal(rLoginOk.data.user, undefined, 'founder-login must not return extra user profile');
        assert.match(rLoginOk.headers.get('cache-control') || '', /no-store/);

        const aal1Jwt = rLoginOk.data.session.access_token;

        // Password-only (aal1) session cannot read leads or open session (also simulates reload at aal1)
        const rReloadAal1 = await callApi(aal1Jwt, { action: 'session' });
        assert.equal(rReloadAal1.status, 403);
        assert.equal(rReloadAal1.data.error, 'mfa_required');
        assert.equal(rReloadAal1.data.mfa_configured, true);
        assert.equal((await callApi(aal1Jwt, { action: 'list_leads' })).status, 403);

        // Wrong TOTP code -> 401, retry with right code -> 200 + fresh aal2 session
        const rBadTotp = await callApi(aal1Jwt, { action: 'verify_totp', code: '000000' }, { ip: '198.51.100.15' });
        assert.equal(rBadTotp.status, 401);
        assert.equal(rBadTotp.data.error, 'invalid_totp_code');

        const rGoodTotp = await callApi(aal1Jwt, { action: 'verify_totp', code: validTotpCode }, { ip: '198.51.100.15' });
        assert.equal(rGoodTotp.status, 200);
        assert.ok(rGoodTotp.data.session?.access_token);
        assert.match(rGoodTotp.headers.get('cache-control') || '', /no-store/);
        const aal2Jwt = rGoodTotp.data.session.access_token;

        // Now founder-api grants access
        const rSession = await callApi(aal2Jwt, { action: 'session' });
        assert.equal(rSession.status, 200);
        assert.equal(rSession.data.founder.aal, 'aal2');
        assert.equal(rSession.data.founder.username, founderUsername);

        // --- TEST 6: Unauthenticated, foreign aal2 (buyer/owner/cashier), missing env ---
        const tokBuyerAal1 = registerToken(buyerId, 'buyer@test.local', { aal: 'aal1' }).jwt;
        const tokBuyerAal2 = registerToken(buyerId, 'buyer@test.local', { aal: 'aal2', amr: [{ method: 'totp' }] }).jwt;
        const tokOwnerAal2 = registerToken(ownerId, 'owner@test.local', { aal: 'aal2', amr: [{ method: 'totp' }] }).jwt;
        const tokCashierAal2 = registerToken(cashierId, 'cashier@test.local', { aal: 'aal2', amr: [{ method: 'totp' }] }).jwt;

        const allDataActions = [
            ...['prospects','save_prospects','overview','directory','business','save_business','create_lead','save_lead','complete_task']
                .map(action => ({ action, id: shopId })),
            { action: 'session' },
            { action: 'list_leads' },
            { action: 'get_lead', lead_id: leadRepairId },
            { action: 'update_lead', lead_id: leadRepairId, status: 'contacted' },
            { action: 'pricelist_download_url', lead_id: leadRepairId },
            { action: 'search_shops', query: 'Salford' },
            { action: 'analytics', days: 30 },
        ];

        for (const payload of allDataActions) {
            assert.equal((await callApi(null, payload)).status, 401);
            assert.equal((await callApi('invalid.jwt.token', payload)).status, 401);
            for (const tok of [tokBuyerAal1, tokBuyerAal2, tokOwnerAal2, tokCashierAal2]) {
                const r = await callApi(tok, payload);
                assert.equal(r.status, 403);
                assert.equal(r.data.error, 'forbidden');
            }
        }

        // Missing VALUON_FOUNDER_TOTP_FACTOR_ID or VALUON_FOUNDER_USER_ID in founder-api -> 403
        envState.VALUON_FOUNDER_TOTP_FACTOR_ID = '';
        assert.equal((await callApi(aal2Jwt, { action: 'session' })).status, 403);
        envState.VALUON_FOUNDER_TOTP_FACTOR_ID = pinnedFactorId;

        envState.VALUON_FOUNDER_USER_ID = '';
        assert.equal((await callApi(aal2Jwt, { action: 'session' })).status, 403);
        envState.VALUON_FOUNDER_USER_ID = founderId;

        // --- TEST 7: Missing / null / malformed / empty / unverified factors & other factor ID ---
        // (a) user.factors is null or malformed string -> must NEVER skip check
        const sidOfAal2 = tokenRegistry.get(aal2Jwt).sessionId;
        const tokNullFactors = registerToken(founderId, founderEmail, {
            aal: 'aal2', amr: [{ method: 'totp' }], sessionId: sidOfAal2, userFactors: null,
        }).jwt;
        assert.equal((await callApi(tokNullFactors, { action: 'list_leads' })).status, 403);

        const tokBadFactorsType = registerToken(founderId, founderEmail, {
            aal: 'aal2', amr: [{ method: 'totp' }], sessionId: sidOfAal2, userFactors: 'corrupted',
        }).jwt;
        assert.equal((await callApi(tokBadFactorsType, { action: 'list_leads' })).status, 403);

        // (b) user.factors is undefined, but authoritative server list has pinned factor -> allowed
        const tokUndefinedUserFactors = registerToken(founderId, founderEmail, {
            aal: 'aal2', amr: [{ method: 'totp' }], sessionId: sidOfAal2, userFactors: undefined,
        }).jwt;
        assert.equal((await callApi(tokUndefinedUserFactors, { action: 'session' })).status, 200);

        // (c) Authoritative server factor list is empty, null, malformed, unverified, or has different ID -> denied!
        for (const [label, badFactors] of [
            ['empty', []],
            ['null', null],
            ['malformed', 'bad'],
            ['unverified-pinned', [{ id: pinnedFactorId, factor_type: 'totp', status: 'unverified' }]],
            ['verified-other-id', [{ id: otherFactorId, factor_type: 'totp', status: 'verified' }]],
            ['verified-phone-same-id', [{ id: pinnedFactorId, factor_type: 'phone', status: 'verified' }]],
        ]) {
            userFactorsByUid.set(founderId, badFactors);
            const r = await callApi(aal2Jwt, { action: 'list_leads' });
            assert.ok(r.status === 403 || r.status === 503, `Factor case ${label} must deny access (got ${r.status})`);
        }

        // (d) Old valid aal2 JWT after pinned factor is deleted -> immediately blocked!
        userFactorsByUid.set(founderId, []);
        const rDeletedFactor = await callApi(aal2Jwt, { action: 'list_leads' });
        assert.equal(rDeletedFactor.status, 403);
        assert.equal(rDeletedFactor.data.error, 'mfa_required');
        assert.equal(rDeletedFactor.data.mfa_configured, false);

        // Restore pinned factor
        userFactorsByUid.set(founderId, [
            { id: pinnedFactorId, factor_type: 'totp', status: 'verified' },
            { id: otherFactorId, factor_type: 'totp', status: 'verified' },
        ]);

        // (e) aal2 obtained via another factor (phone amr OR unbound session_id from second TOTP factor) -> denied!
        const tokPhoneAal2 = registerToken(founderId, founderEmail, {
            aal: 'aal2', amr: [{ method: 'phone' }], sessionId: sidOfAal2,
        }).jwt;
        assert.equal((await callApi(tokPhoneAal2, { action: 'list_leads' })).status, 403);

        const tokOtherTotpSession = registerToken(founderId, founderEmail, {
            aal: 'aal2', amr: [{ method: 'totp' }], sessionId: crypto.randomUUID(),
        }).jwt;
        assert.equal((await callApi(tokOtherTotpSession, { action: 'list_leads' })).status, 403);

        // (f) Server error fetching factor list -> fail closed 503
        listFactorsError = { message: 'auth_service_down' };
        const rListErr = await callApi(aal2Jwt, { action: 'list_leads' });
        listFactorsError = null;
        assert.equal(rListErr.status, 503);
        assert.equal(rListErr.data.error, 'mfa_check_unavailable');

        // --- TEST 8: Existing cabinet functionality preserved (leads, pricelist, manual link, pilots, analytics) ---
        const rList = await callApi(aal2Jwt, { action: 'list_leads', status: 'all', page: 1, page_size: 25 });
        assert.equal(rList.status, 200);
        assert.equal(rList.data.total, 3);
        assert.equal(rList.raw.includes('top_secret_ip_hash'), false);
        assert.equal(rList.raw.includes('pricelist_path'), false);

        signedUrlCalls = [];
        assert.equal((await callApi(aal2Jwt, { action: 'pricelist_download_url', lead_id: leadTamperedPathId })).status, 400);
        assert.equal(signedUrlCalls.length, 0);

        const rDownload = await callApi(aal2Jwt, { action: 'pricelist_download_url', lead_id: leadRepairId });
        assert.equal(rDownload.status, 200);
        assert.equal(rDownload.data.expires_in, 60);
        assert.equal(signedUrlCalls.length, 1);

        const rUpdate = await callApi(aal2Jwt, {
            action: 'update_lead',
            lead_id: leadRepairId,
            status: 'imported',
            founder_notes: 'Called owner, linked manually',
            linked_shop_id: shopId,
        });
        assert.equal(rUpdate.status, 200);
        assert.equal(rUpdate.data.lead.linked_shop_id, shopId);

        const rAnalytics = await callApi(aal2Jwt, { action: 'analytics', days: 30 });
        assert.equal(rAnalytics.status, 200);
        assert.equal(rAnalytics.data.analytics.pilot_summary.linked_pilots_count, 1);

        const run = async (action, params = {}) => {
            const response = await callApi(aal2Jwt, { action, ...params });
            assert.equal(response.status, 200, action + ': ' + response.data.error);
            return response.data;
        };
        await db.exec(`INSERT INTO public.founder_prospects (id,position,profile,evidence)
            VALUES ('one',1,'{"id":"one"}','{}'), ('two',2,'{"id":"two"}','{}')`);
        assert.equal((await run('prospects')).items.length, 2);
        const change = {id:'two', shop_id:shopId, revision:0, progress:{updated:42,status:2,notes:'Test'}};
        await run('save_prospects',{changes:[change]});
        const stale = await callApi(aal2Jwt,{action:'save_prospects',changes:[{...change,id:'one'},change]});
        assert.equal(stale.status,409);
        const saved = (await run('prospects')).items;
        assert.equal(saved[0].revision,0);
        assert.equal(saved[1].progress.notes,'Test');
        assert.equal(saved[1].shop_id,shopId);
        assert.equal((await callApi(aal2Jwt,{action:'save_prospects',changes:[{...change,progress:{status:44,updated:5}}]})).status,400);
        const rights = await db.query(`SELECT has_table_privilege('authenticated','public.founder_prospects','select') AS direct,
            has_function_privilege('anon','public.founder_prospect_list()','execute') AS rpc`);
        assert.deepEqual(rights.rows[0],{direct:false,rpc:false});
        const task = { follow_action: 'Call back', follow_at: '2027-01-03T11:00:00Z' };
        const id = '40000000-0000-4000-8000-000000000075';
        const lead = { id, name: 'IG repair', channel: 'instagram', ...task };
        await run('create_lead', lead);
        await run('create_lead', lead);
        assert.equal((await run('list_leads')).total, 4);
        assert.equal((await run('overview')).tasks[0].id, id);
        await run('save_lead', { ...lead, status: 'contacted', notes: 'Demo booked' });
        assert.equal((await run('get_lead', {lead_id:id})).lead.channel, 'instagram');
        assert.equal((await run('complete_task', {id, target:'lead', ...task})).result.completed, true);
        assert.equal((await run('overview')).task_count, 0);
        await run('update_lead', { lead_id: id, linked_shop_id: shopId });
        assert.equal((await run('analytics')).analytics.pilot_summary.linked_pilots_count, 1);
        assert.equal((await run('directory', {pilots:true})).total, 1);
        assert.equal((await run('business', {id:shopId})).staff, 1);
        await run('save_business', { id:shopId, kind:'qa', direct_pilot:false, ...task });
        assert.equal((await run('analytics')).analytics.pilot_summary.linked_pilots_count, 0);
        assert.equal((await run('analytics', {include_tests:true})).analytics.pilot_summary.linked_pilots_count, 1);
        assert.equal((await run('overview')).task_count, 0);
        assert.equal((await run('overview', {include_tests:true})).task_count, 1);
        assert.equal((await run('directory', {search:'Salford'})).total, 0);
        assert.equal((await run('directory', {search:'Salford', include_tests:true})).total, 1);
        assert.equal((await callApi(aal2Jwt,{action:'save_business', id:shopId, kind:'no'})).status,400);

        const visible = await run('list_leads');
        assert.equal(visible.total,2);
        assert.equal(visible.counts.all,2);
        assert.equal((await run('list_leads',{include_tests:true})).total,4);
        for (const lead_id of [leadRepairId,id]) await run('update_lead',{lead_id,linked_shop_id:null});
        await run('save_business',{id:shopId,kind:'real',direct_pilot:true,channel:'direct'});
        const direct = await run('directory',{pilots:true});
        assert.equal(direct.total,1);
        assert.equal(direct.items[0].id,null);
        assert.match(direct.items[0].shop_name,/Salford/);
        assert.equal((await run('analytics')).analytics.pilot_summary.linked_pilots_count,1);
        await run('save_business',{id:shopId,kind:'real',direct_pilot:false});
        assert.equal((await run('directory',{pilots:true})).total,0);

        const stopped = { ...change, revision:1, progress:{ updated:43,status:8 } };
        await run('save_prospects',{changes:[stopped]});
        const resume = { ...change, revision:2, progress:{ updated:44,status:0,permission:'hold' } };
        assert.equal((await callApi(aal2Jwt,{action:'save_prospects',changes:[resume]})).status,409);
        await run('save_prospects',{changes:[{...resume,resume:true}]});
        const pilot = { ...change, revision:3, enroll:true, progress:{updated:45,status:5,next:'2020-01-01'} };
        await run('save_prospects',{changes:[pilot]});
        assert.equal((await run('prospects')).items[1].is_pilot,true);
        assert.equal((await run('directory',{pilots:true})).total,1);
        assert.equal((await run('overview')).partner_tasks[0].id,'two');
        assert.equal((await run('analytics')).analytics.pilot_summary.linked_pilots_count,1);
        await run('save_business',{id:shopId,kind:'real',direct_pilot:false});

        // --- TEST 9: Explicit logout revokes server-side session binding ---
        const rLogout = await callApi(aal2Jwt, { action: 'logout' });
        assert.equal(rLogout.status, 200);
        const rAfterLogout = await callApi(aal2Jwt, { action: 'list_leads' });
        assert.equal(rAfterLogout.status, 403);
        assert.equal(rAfterLogout.data.error, 'mfa_required');

        // --- TEST 10: Rate limiting including concurrent parallel requests ---
        const burstIp = '203.0.113.77';
        const burstResults = await Promise.all(
            Array.from({ length: 14 }, () =>
                callLogin({ username: 'attacker', password: 'wrong', captchaToken: validCaptchaToken }, { ip: burstIp }),
            ),
        );
        const allowedCount = burstResults.filter((r) => r.status === 401).length;
        const limitedCount = burstResults.filter((r) => r.status === 429).length;
        assert.equal(allowedCount, 10, `Expected exactly 10 attempts before IP rate limit, got ${allowedCount}`);
        assert.equal(limitedCount, 4, `Expected 4 rate-limited responses in concurrent burst, got ${limitedCount}`);

        // --- TEST 11: Static security guards (no self-enrollment, no QR/secret, isolated storage, no SW/dist leak) ---
        const founderHtml = readFileSync('founder.html', 'utf8');
        assert.match(founderHtml, /noindex,\s*nofollow/i);
        assert.match(founderHtml, /id="founder-username"/);
        assert.match(founderHtml, /challenges\.cloudflare\.com\/turnstile\/v0\/api\.js/);
        assert.match(founderHtml, /id="founder-turnstile"/);
        assert.equal(/id="founder-email"/i.test(founderHtml), false, 'founder.html must use username, not email');
        assert.equal(/founder-enroll|qr-код|register\.html|signUp\(/i.test(founderHtml), false, 'founder.html must not contain TOTP enrollment or signup');

        const founderJs = readFileSync('js/founder.js', 'utf8');
        assert.match(founderJs, /mountTurnstile/);
        assert.match(founderJs, /onExpired/);
        assert.match(founderJs, /onError/);
        assert.match(founderJs, /resetFounderTurnstile/);
        assert.equal(/mfa\.enroll|mfa\.unenroll|totp\.qr_code|totp\.secret/i.test(founderJs), false, 'js/founder.js must not enroll/unenroll TOTP or handle QR/secret');

        const totpSetupScript = readFileSync('scripts/founder-totp-setup.mjs', 'utf8');
        assert.match(totpSetupScript, /127\.0\.0\.1/);
        assert.match(totpSetupScript, /captchaToken/);
        assert.match(totpSetupScript, /persistSession:\s*false/);
        assert.equal(/signUp\(/i.test(totpSetupScript), false, 'setup tool must not allow signup');

        const founderSupa = readFileSync('js/founder-supabase.js', 'utf8');
        assert.match(founderSupa, /valuon-founder-auth-token/);
        assert.match(founderSupa, /window\.sessionStorage/);
        assert.match(founderSupa, /cache:\s*'no-store'/);
        assert.match(founderSupa, /signOut\(\{\s*scope:\s*'local'\s*\}\)/);
        assert.equal(founderSupa.includes('localStorage'), false, 'founder-supabase.js must not touch localStorage');

        const swSource = readFileSync('sw.js', 'utf8');
        assert.match(swSource, /pathname === '\/founder'/);
        assert.equal(swSource.includes('founder-totp-setup'), false);

        const configToml = readFileSync('supabase/config.toml', 'utf8');
        assert.match(configToml, /\[functions\.founder-api\]\s*verify_jwt\s*=\s*true/);
        assert.match(configToml, /\[functions\.founder-login\]\s*verify_jwt\s*=\s*false/);

        assert.equal(existsSync('dist/scripts/founder-totp-setup.mjs'), false);

        // --- TEST 12: Zero sensitive secrets/tokens/codes in captured logs ---
        const allLogs = capturedLogs.join('\n');
        assert.equal(allLogs.includes(founderPassword), false, 'Password must never appear in logs');
        assert.equal(allLogs.includes(validTotpCode), false, 'TOTP code must never appear in logs');
        assert.equal(allLogs.includes(aal1Jwt), false, 'JWT must never appear in logs');
        assert.equal(allLogs.includes(aal2Jwt), false, 'JWT must never appear in logs');
        assert.equal(allLogs.includes(founderEmail), false, 'Founder email must never appear in logs');
        assert.equal(allLogs.includes(validCaptchaToken), false, 'Captcha token must never appear in logs');
    } finally {
        console.log = origLog;
        console.warn = origWarn;
        console.error = origError;
        await db.exec('ROLLBACK;');
    }
}
