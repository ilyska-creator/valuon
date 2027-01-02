// Permanent regression tests for F05 (Refund & Void Internal Reason Privacy):
//   - Offline cache sanitization (real stripInternalReceiptReasons from js/offline-cache.js)
//   - verify-receipt Edge Function source & response privacy contract
//   - verify.js UI, copy text, and timeline privacy contract
//   - Buyer dashboard (receipts.js, dashboard-item-documents.js, dashboard-notifications.js)
//   - PDF template (receipt-template.js) & Email template (_shared/receipt-email.ts)
//   - Business UI localization across all 6 locales
//   - SQL rollback roundtrip (apply -> verify -> rollback -> verify pre-F05 -> re-apply)

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { pg_trgm } from '@electric-sql/pglite/contrib/pg_trgm';
import { stripInternalReceiptReasons } from '../js/offline-cache.js';

const MARKER = 'F05_SYNTHETIC_INTERNAL_NOTE_9821';

// 1. Offline cache sanitization (real function)
{
    const legacySnapshot = {
        businessReceipts: [
            {
                id: 'r-1',
                receipt_number: 101,
                lifecycle_status: 'partially_refunded',
                refunded_amount: 25,
                status_reason: MARKER,
                statusReason: MARKER,
                receipt_items: [{ id: 'i-1', item_name: 'Screen', qty: 1, refunded_qty: 1 }],
                receipt_events: [
                    { id: 'e-1', event_type: 'partially_refunded', reason: MARKER, amount_delta: 25, pass_verified: true, created_at: '2027-01-01T10:00:00Z' },
                ],
            },
        ],
        personalReceipts: [
            { id: 'p-1', store_name: 'My Store', notes: 'User personal note kept intact' },
        ],
        businessSummary: { total: 1 },
        personalSummary: { total: 1 },
        syncedAt: 1700000000000,
    };

    const { payload: cleaned, mutated } = stripInternalReceiptReasons(legacySnapshot);
    assert.equal(mutated, true, 'Legacy snapshot with cached reasons must be flagged as mutated');
    const serialized = JSON.stringify(cleaned);
    assert.equal(serialized.includes(MARKER), false, 'Cleaned offline snapshot must never contain internal marker');
    assert.equal('status_reason' in cleaned.businessReceipts[0], false);
    assert.equal('statusReason' in cleaned.businessReceipts[0], false);
    assert.equal('reason' in cleaned.businessReceipts[0].receipt_events[0], false);
    // Preserve non-internal buyer fields & personal receipts intact
    assert.equal(cleaned.businessReceipts[0].lifecycle_status, 'partially_refunded');
    assert.equal(cleaned.businessReceipts[0].refunded_amount, 25);
    assert.equal(cleaned.businessReceipts[0].receipt_events[0].pass_verified, true);
    assert.equal(cleaned.businessReceipts[0].receipt_items[0].item_name, 'Screen');
    assert.equal(cleaned.personalReceipts[0].notes, 'User personal note kept intact');
    assert.equal(cleaned.syncedAt, 1700000000000);

    // Idempotent second pass
    const second = stripInternalReceiptReasons(cleaned);
    assert.equal(second.mutated, false, 'Already-clean snapshot must not report mutation');
}

// 2. Edge Function verify-receipt contract
{
    const verifyFn = readFileSync('supabase/functions/verify-receipt/index.ts', 'utf8');
    assert.ok(verifyFn.includes('statusReason: null,'), 'verify-receipt must return statusReason: null');
    assert.equal(verifyFn.includes('receipt.status_reason'), false, 'verify-receipt must never read or return receipt.status_reason');
}

// 3. Public Verify UI, copy text, timeline
{
    const verifyJs = readFileSync('js/verify.js', 'utf8');
    assert.equal(verifyJs.includes('receipt.status_reason'), false, 'verify.js must not read receipt.status_reason');
    assert.equal(verifyJs.includes('lastResultData.statusReason'), false, 'verify.js copy text must not include statusReason');
    assert.equal(verifyJs.includes('fallbackStatusReason'), false, 'verify.js timeline must not fall back to statusReason');
    assert.equal(verifyJs.includes('ev.reason'), false, 'verify.js timeline must not read ev.reason');
}

// 4. Buyer dashboard, item documents, notifications, PDF, Email
{
    const receiptsJs = readFileSync('js/receipts.js', 'utf8');
    assert.equal(receiptsJs.includes('status_reason'), false, 'js/receipts.js must not reference status_reason');
    assert.equal(receiptsJs.includes('ev.reason'), false, 'js/receipts.js must not render ev.reason');
    assert.equal(/from\('business_receipts'\)\s*\n\s*\.select\('\*/.test(receiptsJs), false, 'js/receipts.js must not use select(*) on business_receipts');

    const itemDocsJs = readFileSync('js/dashboard-item-documents.js', 'utf8');
    assert.equal(/from\('business_receipts'\)\s*\n\s*\.select\('\*/.test(itemDocsJs), false, 'js/dashboard-item-documents.js must not use select(*) on business_receipts');

    const notifJs = readFileSync('js/dashboard-notifications.js', 'utf8');
    assert.equal(notifJs.includes('p.reason'), false, 'js/dashboard-notifications.js must not render p.reason');

    const pdfTpl = readFileSync('js/receipt-template.js', 'utf8');
    assert.equal(pdfTpl.includes('status_reason') || pdfTpl.includes('statusReason'), false, 'PDF template must not render status_reason');

    const emailTs = readFileSync('supabase/functions/_shared/receipt-email.ts', 'utf8');
    assert.equal(emailTs.includes('status_reason') || emailTs.includes('statusReason'), false, 'Receipt email must not include status_reason');
}

// 5. Business UI localization across all 6 locales
{
    for (const lang of ['en', 'ru', 'de', 'fr', 'es', 'et']) {
        const dict = JSON.parse(readFileSync(`i18n/${lang}/business.json`, 'utf8'));
        assert.ok(dict.lifecycle_reason_label && dict.lifecycle_reason_label.length > 0, `${lang}: missing lifecycle_reason_label`);
        assert.ok(dict.lifecycle_reason_placeholder && dict.lifecycle_reason_placeholder.length > 0, `${lang}: missing lifecycle_reason_placeholder`);
        assert.ok(dict.lifecycle_reason_internal_hint && dict.lifecycle_reason_internal_hint.length > 0, `${lang}: missing lifecycle_reason_internal_hint`);
        assert.equal(/\(visible to the customer\)|\(увидит покупатель\)|\(für den Kunden sichtbar\)|\(visible par le client\)|\(visible para el cliente\)|\(nähtav kliendile\)/i.test(dict.lifecycle_reason_placeholder), false, `${lang}: placeholder must not claim reason is visible to customer`);
    }
}

// 6. Rollback SQL roundtrip (apply -> verify -> rollback -> verify pre-F05 -> re-apply)
{
    const rollbackSql = readFileSync('supabase/rollbacks/20270102050000_refund_reason_privacy.rollback.sql', 'utf8');
    const stripped = rollbackSql.replace(/--.*$/gm, '');
    assert.equal(/\bCASCADE\b/i.test(stripped), false, 'Rollback SQL must not use DROP CASCADE');

    const schema = execFileSync('python3', ['supabase/bootstrap/build.py'], { encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 })
        .replace(/^CREATE EXTENSION IF NOT EXISTS (pg_net|pg_cron|pgcrypto).*$/gm, '');
    const migrationSql = readFileSync('supabase/migrations/20270102050000_refund_reason_privacy.sql', 'utf8');
    const db = new PGlite({ extensions: { pg_trgm } });
    try {
        await db.exec(readFileSync('tests/fixture.sql', 'utf8'));
        await db.exec(schema);

        // Verify F05 active: get_shop_receipt_internal_reasons exists, authenticated lacks SELECT on status_reason
        const active = await db.query(`
            SELECT
              EXISTS(SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public' AND p.proname='get_shop_receipt_internal_reasons') AS has_rpc,
              has_column_privilege('authenticated', 'public.business_receipts', 'status_reason', 'SELECT') AS auth_br_reason,
              has_column_privilege('authenticated', 'public.receipt_events', 'reason', 'SELECT') AS auth_re_reason
        `);
        assert.equal(active.rows[0].has_rpc, true);
        assert.equal(active.rows[0].auth_br_reason, false);
        assert.equal(active.rows[0].auth_re_reason, false);

        // Rollback
        await db.exec(rollbackSql);
        const rolled = await db.query(`
            SELECT
              EXISTS(SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public' AND p.proname='get_shop_receipt_internal_reasons') AS has_rpc,
              has_column_privilege('authenticated', 'public.business_receipts', 'status_reason', 'SELECT') AS auth_br_reason,
              has_column_privilege('authenticated', 'public.receipt_events', 'reason', 'SELECT') AS auth_re_reason
        `);
        assert.equal(rolled.rows[0].has_rpc, false);
        assert.equal(rolled.rows[0].auth_br_reason, true);
        assert.equal(rolled.rows[0].auth_re_reason, true);

        // Re-apply
        await db.exec(migrationSql);
        const reapplied = await db.query(`
            SELECT
              EXISTS(SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public' AND p.proname='get_shop_receipt_internal_reasons') AS has_rpc,
              has_column_privilege('authenticated', 'public.business_receipts', 'status_reason', 'SELECT') AS auth_br_reason,
              has_column_privilege('authenticated', 'public.receipt_events', 'reason', 'SELECT') AS auth_re_reason
        `);
        assert.equal(reapplied.rows[0].has_rpc, true);
        assert.equal(reapplied.rows[0].auth_br_reason, false);
        assert.equal(reapplied.rows[0].auth_re_reason, false);
    } finally {
        await db.close();
    }
}

console.log('PASS refund-reason-privacy.mjs (offline cache + verify/buyer/PDF/email + 6 locales + rollback roundtrip)');
