// Run from any directory. No database URL, persistent files or production credentials.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { testBuyerPass } from './buyer-pass-edge.mjs';
import { testAuthoritativeIssueReceipt } from './issue-receipt-authoritative.mjs';
import { testEdgeCurrencyIntegrity } from './edge-currency-integrity.mjs';
import { testFounderApi } from './founder-api.mjs';
import { PGlite } from '@electric-sql/pglite';
import { pg_trgm } from '@electric-sql/pglite/contrib/pg_trgm';

process.chdir(fileURLToPath(new URL('../', import.meta.url)));
function run(file, tz = 'UTC') {
    execFileSync(process.execPath, ['tests/' + file], {
        stdio: 'inherit', env: { ...process.env, TZ: tz },
    });
    console.log('PASS', file, tz);
}

for (const tz of ['UTC', 'Europe/Tallinn', 'America/Los_Angeles']) run('warranty-days.mjs', tz);
for (const file of ['receipt-money.mjs', 'quick-pos-pending.mjs', 'cashier-access-guard.mjs', 'dashboard-items-navigation.mjs', 'personal-receipt-sync.mjs', 'personal-receipt-delete.mjs', 'business-loader.mjs', 'business-receipt-snapshot.mjs', 'business-team-smoke.mjs', 'business-polish-guards.mjs', 'business-terminals-race.mjs', 'pos-currency-guard.mjs', 'catalog-currency-confirm.mjs', 'catalog-import-currency.mjs', 'currency-rollback.mjs', 'refund-reason-privacy.mjs', 'seller-display-channels.mjs', 'quick-pos-terminal.mjs', 'signature-v4.mjs', 'receipt-prefix.mjs', 'receipt-motion.mjs', 'pass-receipt.mjs', 'pwa-offline.mjs', 'account-cleanup.mjs']) run(file);

// PostgreSQL supplies gen_random_uuid. Cron and outbound http are not used in this fixture.
const schema = execFileSync('python3', ['supabase/bootstrap/build.py'], {encoding: 'utf8', maxBuffer: 8 * 1024 * 1024})
    .replace(/^CREATE EXTENSION IF NOT EXISTS (pg_net|pg_cron|pgcrypto).*$/gm, '');
const db = new PGlite({ extensions: { pg_trgm } });
let stage = 'fixture';
try {
    await db.exec(readFileSync('tests/fixture.sql', 'utf8'));
    stage = 'bootstrap';
    await db.exec(schema);
    await db.exec('SET plpgsql.check_asserts = on; SET TIME ZONE \'UTC\';');
    stage = 'buyer-pass-edge';
    await testBuyerPass(db);
    console.log('PASS',stage);
    stage = 'issue-receipt-authoritative';
    await testAuthoritativeIssueReceipt(db);
    console.log('PASS',stage);
    stage = 'edge-currency-integrity';
    await testEdgeCurrencyIntegrity(db);
    console.log('PASS',stage);
    stage = 'founder-api';
    await testFounderApi(db);
    console.log('PASS',stage);
    for (stage of ['receipt-revision', 'receipt-atomic', 'receipt-lifecycle', 'buyer-pass', 'manual-refund', 'receipt-pages', 'buyer-pages', 'account-cleanup', 'staff-locations', 'business-identity', 'warranty-notifications', 'founder-cabinet', 'currency-integrity', 'refund-reason-privacy']) {
        await db.exec(readFileSync('tests/' + stage + '.sql', 'utf8'));
        console.log('PASS', stage + '.sql');
    }
} catch (error) {
    console.error('FAIL', stage, error.message, error.detail || '', error.where || '');
    process.exitCode = 1;
} finally {
    await db.close();
}
