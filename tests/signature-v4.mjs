import assert from 'node:assert/strict';
import {
  buildSignaturePayloadV1,
  buildSignaturePayloadV2,
  buildSignaturePayloadV3,
  buildSignaturePayloadV4,
  canonicalizeJson,
  hashSellerSnapshot,
} from '../supabase/functions/_shared/receipt-signature.ts';

// 1. Canonical JSON key ordering must be invariant across object key orders
const snapA = {
  version: 1,
  location: { id: 'loc-1', name: 'Leeds', phone: null, email: 'leeds@ifix.example', phone_mode: 'hidden', email_mode: 'custom' },
  business: { name: 'iFix', country: 'GB', currency: 'GBP', website: 'https://ifix.example' },
  legal: { name: 'iFix Repairs Ltd', vat_number: 'GB123456789', registration_number: '12345678', registered_address: '25 Business Road' },
};
const snapB = {
  business: { website: 'https://ifix.example', currency: 'GBP', country: 'GB', name: 'iFix' },
  legal: { registered_address: '25 Business Road', registration_number: '12345678', vat_number: 'GB123456789', name: 'iFix Repairs Ltd' },
  version: 1,
  location: { email_mode: 'custom', phone_mode: 'hidden', email: 'leeds@ifix.example', phone: null, name: 'Leeds', id: 'loc-1' },
};

assert.equal(canonicalizeJson(snapA), canonicalizeJson(snapB), 'canonicalizeJson must ignore key order');
const hashA = await hashSellerSnapshot(snapA);
const hashB = await hashSellerSnapshot(snapB);
assert.equal(hashA, hashB, 'SHA-256 of reordered seller_snapshot must match');
assert.match(hashA, /^[0-9a-f]{64}$/);

// 2. Ed25519 sign + verify for v1, v2, v3, v4
const kp = await crypto.subtle.generateKey({ name: 'Ed25519', namedCurve: 'Ed25519' }, true, ['sign', 'verify']);
const items = [{
  itemName: 'iPhone 15 Screen Repair',
  itemKind: 'service',
  serialNumber: '354123456789012',
  qty: 1,
  unitPrice: 100,
  discountRate: 0,
  vatRate: 20,
  warrantyMonths: 0,
  warrantyDays: 180,
  netTotal: 100,
  vatAmount: 20,
}];

const p1 = buildSignaturePayloadV1({ taxId: 'LEGACY', purchaseDate: '2026-12-29T10:00:00Z', items, netTotal: 100, vatAmount: 20, grossTotal: 120 });
const p2 = buildSignaturePayloadV2({ taxId: 'LEGACY', receiptNumber: 10001, currency: 'GBP', posSerial: 'POS-1', paymentMethod: 'card', purchaseDate: '2026-12-29T10:00:00Z', items, netTotal: 100, vatAmount: 20, grossTotal: 120 });
const p3 = buildSignaturePayloadV3({ taxId: 'LEGACY', receiptNumber: 10001, currency: 'GBP', posSerial: 'POS-1', paymentMethod: 'card', purchaseDate: '2026-12-29T10:00:00Z', items, netTotal: 100, vatAmount: 20, grossTotal: 120, warrantyTerms: '180 days' });
const p4 = buildSignaturePayloadV4({ taxId: null, receiptNumber: 10001, currency: 'GBP', posSerial: 'POS-1', paymentMethod: 'card', purchaseDate: '2026-12-29T10:00:00Z', items, netTotal: 100, vatAmount: 20, grossTotal: 120, warrantyTerms: '180 days', sellerSnapshotHash: hashA });

for (const payload of [p1, p2, p3, p4]) {
  const bytes = new TextEncoder().encode(payload);
  const sig = await crypto.subtle.sign('Ed25519', kp.privateKey, bytes);
  const ok = await crypto.subtle.verify('Ed25519', kp.publicKey, sig, bytes);
  assert.equal(ok, true);
}

// 3. Tampering ANY field inside seller_snapshot (e.g. vat_number) MUST invalidate v4 signature
const sigV4 = await crypto.subtle.sign('Ed25519', kp.privateKey, new TextEncoder().encode(p4));
const tamperedSnap = structuredClone(snapA);
tamperedSnap.legal.vat_number = 'GB999999999';
const tamperedHash = await hashSellerSnapshot(tamperedSnap);
assert.notEqual(tamperedHash, hashA);
const p4Tampered = buildSignaturePayloadV4({ taxId: null, receiptNumber: 10001, currency: 'GBP', posSerial: 'POS-1', paymentMethod: 'card', purchaseDate: '2026-12-29T10:00:00Z', items, netTotal: 100, vatAmount: 20, grossTotal: 120, warrantyTerms: '180 days', sellerSnapshotHash: tamperedHash });
const tamperedOk = await crypto.subtle.verify('Ed25519', kp.publicKey, sigV4, new TextEncoder().encode(p4Tampered));
assert.equal(tamperedOk, false, 'Tampered seller_snapshot MUST fail Ed25519 verification');

console.log('PASS signature-v4.mjs');
