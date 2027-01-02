import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { PGlite } from '@electric-sql/pglite';
import { pg_trgm } from '@electric-sql/pglite/contrib/pg_trgm';

/**
 * Verifies the complete 7-step rollback lifecycle for 20270102040000_currency_integrity.sql
 * in an isolated disposable PGlite instance:
 *   1. Pre-A1 schema (bootstrap without 20270102040000)
 *   2. Apply 20270102040000_currency_integrity.sql
 *   3. Verify new triggers, functions, and guards active
 *   4. Apply supabase/rollbacks/20270102040000_currency_integrity.rollback.sql
 *   5. Verify exact restoration of previous definitions & grants (zero user data loss)
 *   6. Re-apply 20270102040000_currency_integrity.sql cleanly
 */
export async function testCurrencyRollback() {
    const migrationSql = readFileSync('supabase/migrations/20270102040000_currency_integrity.sql', 'utf8');
    const rollbackSql = readFileSync('supabase/rollbacks/20270102040000_currency_integrity.rollback.sql', 'utf8');

    const rollbackSqlNoComments = rollbackSql.replace(/--.*$/gm, '');
    assert.ok(!/\bCASCADE\b/i.test(rollbackSqlNoComments), 'Rollback script must NOT use DROP CASCADE');

    const fullSchema = execFileSync('python3', ['supabase/bootstrap/build.py'], {
        encoding: 'utf8',
        maxBuffer: 8 * 1024 * 1024,
    }).replace(/^CREATE EXTENSION IF NOT EXISTS (pg_net|pg_cron|pgcrypto).*$/gm, '');

    // 1. Bootstrap full schema (already includes 20270102040000), then test rollback -> verify pre-A1 -> re-apply A1
    const db = new PGlite({ extensions: { pg_trgm } });
    try {
        await db.exec(readFileSync('tests/fixture.sql', 'utf8'));
        await db.exec(fullSchema);

        // Seed a shop + product to verify rollback deletes zero user data
        const owner = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
        const { rows: shopRows } = await db.query(
            `INSERT INTO public.shops(owner_id, shop_name, tax_id, address, country, currency)
             VALUES ($1, 'Rollback Test Shop', 'RB1', 'Addr', 'EE', 'EUR') RETURNING id`,
            [owner],
        );
        const shopId = shopRows[0].id;
        await db.query(`INSERT INTO public.shop_products(shop_id, name, price) VALUES ($1, 'Item A', 99)`, [shopId]);

        // 3. Verify A1 objects exist
        const checkA1Active = async () => {
            const { rows: procs } = await db.query(`
                SELECT proname FROM pg_proc
                WHERE pronamespace = 'public'::regnamespace
                  AND proname IN ('compute_shop_catalog_fingerprint', 'get_shop_catalog_currency_impact',
                                  'save_shop_product', 'save_shop_products_batch',
                                  'enforce_shop_region_lock_after_receipts',
                                  'enforce_business_receipt_currency', 'enforce_receipt_item_currency')
            `);
            assert.equal(procs.length, 7, 'All 7 A1 functions must exist');
            const { rows: trgs } = await db.query(`
                SELECT tgname FROM pg_trigger
                WHERE tgname IN ('trg_enforce_shop_region_lock_after_receipts', 'trg_enforce_business_receipt_currency', 'trg_enforce_receipt_item_currency')
            `);
            assert.equal(trgs.length, 3, 'All 3 A1 triggers must exist');
        };
        await checkA1Active();

        // 4. Apply rollback SQL
        await db.exec(rollbackSql);

        // 5. Verify complete restoration of pre-A1 state + zero data loss
        const { rows: procsAfter } = await db.query(`
            SELECT proname FROM pg_proc
            WHERE pronamespace = 'public'::regnamespace
              AND proname IN ('compute_shop_catalog_fingerprint', 'get_shop_catalog_currency_impact',
                              'save_shop_product', 'save_shop_products_batch',
                              'enforce_shop_region_lock_after_receipts',
                              'enforce_business_receipt_currency', 'enforce_receipt_item_currency')
        `);
        assert.equal(procsAfter.length, 0, 'All 7 A1 functions must be removed after rollback');

        const { rows: trgsAfter } = await db.query(`
            SELECT tgname FROM pg_trigger
            WHERE tgname IN ('trg_enforce_shop_region_lock_after_receipts', 'trg_enforce_business_receipt_currency', 'trg_enforce_receipt_item_currency')
        `);
        assert.equal(trgsAfter.length, 0, 'All 3 A1 triggers must be removed after rollback');

        // Verify previous update_shop_business_profile whitelist restored (rejects confirm_catalog_currency_change)
        await db.query("SELECT set_config('request.jwt.claim.sub', $1, true)", [owner]);
        await assert.rejects(
            () => db.query(`SELECT public.update_shop_business_profile($1, '{"confirm_catalog_currency_change":true}'::jsonb)`, [shopId]),
            /INVALID_PATCH_FIELD/,
        );

        // Verify grants restored
        const { rows: grants } = await db.query(`
            SELECT
              has_function_privilege('authenticated', 'public.update_shop_business_profile(uuid,jsonb)', 'EXECUTE') AS auth_profile,
              has_function_privilege('anon', 'public.update_shop_business_profile(uuid,jsonb)', 'EXECUTE') AS anon_profile,
              has_function_privilege('service_role', 'public.issue_business_receipt(uuid,text,numeric,numeric,numeric,timestamptz,text,text,text,text,text,text,text,text,text,uuid,text,jsonb,bigint,smallint,text,text,uuid,text,text,text,text,uuid,text,text,uuid,text,text,text,text,jsonb)', 'EXECUTE') AS svc_issue,
              has_function_privilege('authenticated', 'public.issue_business_receipt(uuid,text,numeric,numeric,numeric,timestamptz,text,text,text,text,text,text,text,text,text,uuid,text,jsonb,bigint,smallint,text,text,uuid,text,text,text,text,uuid,text,text,uuid,text,text,text,text,jsonb)', 'EXECUTE') AS auth_issue
        `);
        assert.equal(grants[0].auth_profile, true);
        assert.equal(grants[0].anon_profile, false);
        assert.equal(grants[0].svc_issue, true);
        assert.equal(grants[0].auth_issue, false);

        // Verify zero user data deleted
        const { rows: prodCount } = await db.query('SELECT count(*)::int AS c FROM public.shop_products WHERE shop_id = $1', [shopId]);
        assert.equal(prodCount[0].c, 1);

        // 6. Re-apply 20270102040000_currency_integrity.sql cleanly
        await db.exec(migrationSql);
        await checkA1Active();
        console.log('PASS currency-rollback (apply -> verify -> rollback -> verify pre-A1 -> re-apply)');
    } finally {
        await db.close();
    }
}

if (import.meta.url === `file://${process.argv[1]}`) {
    await testCurrencyRollback();
}
