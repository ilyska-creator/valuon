// supabase/functions/ecom-webhook/index.ts
//
// Inbound E-commerce Webhooks for Shopify & WooCommerce.
// Routed via Vercel rewrite: /api/v1/webhooks/:provider/:token -> /functions/v1/ecom-webhook/:provider/:token
// - Verifies native HMAC-SHA256 Base64 signature on raw request bytes
// - Handles WooCommerce webhook save ping (webhook_id=...)
// - Issues Ed25519 v2 cryptographically signed receipts on Order Paid / Completed
// - Handles Refund / Cancel via api_change_receipt_lifecycle RPC
// - Logs every event to ecom_webhook_events for merchant visibility in Business Dashboard

import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.49.1";
import { buildSignaturePayloadV3, buildSignaturePayloadV4, hashSellerSnapshot, normalizeWarrantyTerms } from "../_shared/receipt-signature.ts";
import { extractClientIp } from "../_shared/ip.ts";
import { sendReceiptEmailWithQuota } from "../_shared/receipt-email.ts";
import { round2 } from "../_shared/receipt-money.ts";
import {
  fetchFreshShopCurrency,
  isCurrencyMismatchRpcError,
  normalizeShopCurrency,
  parseCurrencyCode,
} from "../_shared/currency.ts";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const E164_REGEX = /^\+[1-9]\d{6,14}$/;
const SHORT_CODE_ALPHABET = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });
}

function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let bin = "";
  for (let i = 0; i < bytes.byteLength; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin);
}

function base64ToArrayBuffer(base64: string): ArrayBuffer {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes.buffer;
}

function timingSafeEqual(a: string, b: string): boolean {
  if (!a || !b || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

async function computeHmacSha256Base64(secret: string, rawBody: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(rawBody));
  return arrayBufferToBase64(sig);
}

async function importPrivateKey(base64Key: string): Promise<CryptoKey> {
  return await crypto.subtle.importKey(
    "pkcs8",
    base64ToArrayBuffer(base64Key),
    { name: "Ed25519", namedCurve: "Ed25519" },
    true,
    ["sign"],
  );
}

async function signPayload(data: string, privateKey: CryptoKey): Promise<string> {
  const signature = await crypto.subtle.sign("Ed25519", privateKey, new TextEncoder().encode(data));
  return arrayBufferToBase64(signature);
}

function generateShortCode(len = 10): string {
  const bytes = new Uint8Array(len);
  crypto.getRandomValues(bytes);
  let out = "";
  for (let i = 0; i < len; i++) out += SHORT_CODE_ALPHABET[bytes[i] % SHORT_CODE_ALPHABET.length];
  return out;
}

function generateClaimToken(bytesLen = 24): string {
  const bytes = new Uint8Array(bytesLen);
  crypto.getRandomValues(bytes);
  let bin = "";
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function sanitizeEmail(raw: unknown): string {
  const s = typeof raw === "string" ? raw.trim().toLowerCase() : "";
  return s && s.length <= 254 && EMAIL_REGEX.test(s) ? s : "";
}

const COUNTRY_DIAL_CODES: Record<string, string> = {
  EE: "372", LV: "371", LT: "370", FI: "358", SE: "46", NO: "47", DK: "45",
  DE: "49", FR: "33", ES: "34", IT: "39", NL: "31", BE: "32", AT: "43", CH: "41",
  PL: "48", CZ: "420", SK: "421", PT: "351", IE: "353", GB: "44", US: "1", CA: "1",
  RU: "7", UA: "380", KZ: "7", GE: "995", AM: "374", AU: "61", NZ: "64",
};

function sanitizePhone(raw: unknown, countryCode?: unknown): string {
  if (typeof raw !== "string") return "";
  const cleaned = raw.trim().replace(/[^\d+]/g, "");
  if (!cleaned) return "";
  if (cleaned.startsWith("+")) {
    return E164_REGEX.test(cleaned) ? cleaned : "";
  }
  if (cleaned.startsWith("00")) {
    const candidate = `+${cleaned.slice(2)}`;
    return E164_REGEX.test(candidate) ? candidate : "";
  }
  const cc = typeof countryCode === "string" ? countryCode.trim().toUpperCase() : "";
  const dial = COUNTRY_DIAL_CODES[cc];
  if (!dial) return "";
  const local = cleaned.replace(/^0+/, "");
  if (!local) return "";
  const candidate = local.startsWith(dial) && local.length >= dial.length + 6
    ? `+${local}`
    : `+${dial}${local}`;
  return E164_REGEX.test(candidate) ? candidate : "";
}

function extractProviderAndToken(url: URL): { provider: "shopify" | "woocommerce"; token: string } | null {
  const raw = url.pathname.replace(/\/+$/, "");
  const match = raw.match(/(?:\/functions\/v1\/ecom-webhook|\/ecom-webhook|\/api\/v1\/webhooks)\/(shopify|woocommerce)\/([A-Za-z0-9_-]{16,128})$/);
  if (!match) return null;
  return { provider: match[1] as "shopify" | "woocommerce", token: match[2] };
}

interface NormalizedLineItem {
  item_name: string;
  external_line_item_id?: string | null;
  qty: number;
  unit_price: number;
  price_incl_vat: boolean;
  vat_rate: number;
  warranty_months: number;
  discount: number;
}

interface NormalizedOrder {
  external_order_id: string;
  idempotency_key: string;
  customer_email: string;
  customer_phone: string;
  currency: string | null;
  currency_error: "missing_currency" | "invalid_currency" | null;
  purchase_date: string;
  items: NormalizedLineItem[];
}

function parseShopifyOrder(
  payload: Record<string, unknown>,
  shopDefaultVat: number,
  defaultWarrantyMonths: number,
): NormalizedOrder | null {
  const orderId = payload.id ? String(payload.id).trim() : "";
  if (!orderId) return null;

  const customer = (payload.customer && typeof payload.customer === "object")
    ? (payload.customer as Record<string, unknown>)
    : {};
  const billing = (payload.billing_address && typeof payload.billing_address === "object")
    ? (payload.billing_address as Record<string, unknown>)
    : {};
  const shipping = (payload.shipping_address && typeof payload.shipping_address === "object")
    ? (payload.shipping_address as Record<string, unknown>)
    : {};

  const customerEmail = sanitizeEmail(payload.email || payload.contact_email || customer.email);
  const customerCountry = billing.country_code || shipping.country_code || "";
  const customerPhone = sanitizePhone(payload.phone || billing.phone || shipping.phone || customer.phone, customerCountry);
  const taxesIncluded = payload.taxes_included === true;
  // Shopify line_items[].price, total_discount, and discount_allocations[].amount
  // are always denominated in payload.currency (shop money), NOT presentment_currency.
  // Never silently substitute business currency if payload.currency is missing or invalid.
  const parsedCurrency = parseCurrencyCode(payload.currency);
  const currency = parsedCurrency.ok ? parsedCurrency.value : null;
  const currencyError = parsedCurrency.ok
    ? null
    : (parsedCurrency.reason === "missing" ? "missing_currency" : "invalid_currency");
  const purchaseDate = typeof payload.processed_at === "string" && payload.processed_at.trim()
    ? payload.processed_at.trim()
    : (typeof payload.created_at === "string" && payload.created_at.trim()
      ? payload.created_at.trim()
      : new Date().toISOString());

  const rawItems = Array.isArray(payload.line_items) ? payload.line_items : [];
  const items: NormalizedLineItem[] = [];
  for (const rawIt of rawItems.slice(0, 200)) {
    const it = (rawIt && typeof rawIt === "object") ? (rawIt as Record<string, unknown>) : null;
    if (!it) continue;
    const title = String(it.name || it.title || "Item").trim().slice(0, 200);
    const qty = Math.max(1, Number(it.quantity ?? 1) || 1);
    const unitPrice = Math.max(0, Number(it.price ?? 0) || 0);
    const allocDiscount = Array.isArray(it.discount_allocations)
      ? (it.discount_allocations as Array<Record<string, unknown>>).reduce(
        (acc, alloc) => acc + Math.max(0, Number(alloc?.amount ?? 0) || 0),
        0,
      )
      : 0;
    const rawTotalDiscount = Math.max(0, Number(it.total_discount ?? 0) || 0);
    const totalDiscount = allocDiscount > 0 ? allocDiscount : rawTotalDiscount;
    const grossLine = qty * unitPrice;
    const discountPct = grossLine > 0 && totalDiscount > 0
      ? Math.min(100, round2((totalDiscount / grossLine) * 100))
      : 0;

    let vatRate = shopDefaultVat;
    if (Array.isArray(it.tax_lines) && it.tax_lines.length > 0) {
      const rateSum = (it.tax_lines as Array<Record<string, unknown>>).reduce(
        (acc, tl) => acc + (Number(tl?.rate ?? 0) || 0),
        0,
      );
      if (rateSum >= 0 && rateSum <= 1) vatRate = round2(rateSum * 100);
    }

    const extLineId = it.id != null ? String(it.id).trim().slice(0, 120) : null;
    items.push({
      item_name: title,
      external_line_item_id: extLineId || null,
      qty,
      unit_price: unitPrice,
      price_incl_vat: taxesIncluded,
      vat_rate: vatRate,
      warranty_months: defaultWarrantyMonths,
      discount: discountPct,
    });
  }

  if (items.length === 0) return null;

  return {
    external_order_id: `shopify:${orderId}`,
    idempotency_key: `shopify:order:${orderId}`,
    customer_email: customerEmail,
    customer_phone: customerPhone,
    currency,
    currency_error: currencyError,
    purchase_date: purchaseDate,
    items,
  };
}

function parseWooCommerceOrder(
  payload: Record<string, unknown>,
  shopDefaultVat: number,
  defaultWarrantyMonths: number,
): NormalizedOrder | null {
  const orderId = payload.id ? String(payload.id).trim() : "";
  if (!orderId) return null;

  const billing = (payload.billing && typeof payload.billing === "object")
    ? (payload.billing as Record<string, unknown>)
    : {};

  const customerEmail = sanitizeEmail(billing.email);
  const customerPhone = sanitizePhone(billing.phone, billing.country);
  // WooCommerce line_items[].total and total_tax are denominated in payload.currency.
  // Never silently substitute business currency if payload.currency is missing or invalid.
  const parsedCurrency = parseCurrencyCode(payload.currency);
  const currency = parsedCurrency.ok ? parsedCurrency.value : null;
  const currencyError = parsedCurrency.ok
    ? null
    : (parsedCurrency.reason === "missing" ? "missing_currency" : "invalid_currency");
  const rawDate = typeof payload.date_paid_gmt === "string" && payload.date_paid_gmt.trim()
    ? payload.date_paid_gmt.trim()
    : (typeof payload.date_created_gmt === "string" && payload.date_created_gmt.trim()
      ? payload.date_created_gmt.trim()
      : new Date().toISOString());
  const purchaseDate = rawDate.endsWith("Z") || /[+-]\d\d:\d\d$/.test(rawDate) ? rawDate : `${rawDate}Z`;

  const rawItems = Array.isArray(payload.line_items) ? payload.line_items : [];
  const items: NormalizedLineItem[] = [];
  for (const rawIt of rawItems.slice(0, 200)) {
    const it = (rawIt && typeof rawIt === "object") ? (rawIt as Record<string, unknown>) : null;
    if (!it) continue;
    const title = String(it.name || "Item").trim().slice(0, 200);
    const qty = Math.max(1, Number(it.quantity ?? 1) || 1);
    // In WooCommerce, line_items[].total is net after discounts, total_tax is tax on that line
    const lineNet = Math.max(0, Number(it.total ?? 0) || 0);
    const lineTax = Math.max(0, Number(it.total_tax ?? 0) || 0);
    const unitNet = qty > 0 ? Math.round((lineNet / qty) * 10000) / 10000 : 0;
    const vatRate = lineNet > 0 && lineTax > 0
      ? Math.min(100, round2((lineTax / lineNet) * 100))
      : (lineTax === 0 ? 0 : shopDefaultVat);

    items.push({
      item_name: title,
      qty,
      unit_price: unitNet,
      price_incl_vat: false,
      vat_rate: vatRate,
      warranty_months: defaultWarrantyMonths,
      discount: 0,
    });
  }

  if (items.length === 0) return null;

  return {
    external_order_id: `wc:${orderId}`,
    idempotency_key: `wc:order:${orderId}`,
    customer_email: customerEmail,
    customer_phone: customerPhone,
    currency,
    currency_error: currencyError,
    purchase_date: purchaseDate,
    items,
  };
}

// deno-lint-ignore no-explicit-any
async function logWebhookEvent(admin: any, params: {
  shopId: string;
  integrationId: string;
  provider: string;
  topic: string;
  externalOrderId?: string | null;
  status: "processed" | "ignored" | "duplicate" | "error";
  receiptNumber?: number | null;
  errorMessage?: string | null;
}): Promise<{ ok: boolean; error?: unknown }> {
  const nowIso = new Date().toISOString();
  const [insertRes, updateRes] = await Promise.all([
    admin.from("ecom_webhook_events").insert({
      shop_id: params.shopId,
      provider: params.provider,
      topic: params.topic.slice(0, 100),
      external_order_id: params.externalOrderId ? params.externalOrderId.slice(0, 128) : null,
      status: params.status,
      receipt_number: params.receiptNumber ?? null,
      error_message: params.errorMessage ? params.errorMessage.slice(0, 400) : null,
    }),
    admin.from("shop_integrations").update({
      last_event_at: nowIso,
      last_error: params.status === "error" ? (params.errorMessage || "webhook_error").slice(0, 400) : null,
      updated_at: nowIso,
    }).eq("id", params.integrationId),
  ]);
  if (insertRes?.error) {
    console.error("[ecom-webhook] failed to persist ecom_webhook_events:", insertRes.error);
    return { ok: false, error: insertRes.error };
  }
  if (updateRes?.error) {
    console.warn("[ecom-webhook] failed to update shop_integrations metadata:", updateRes.error);
  }
  return { ok: true };
}

// Persist a permanent order error (e.g. currency_mismatch / missing_currency / invalid_currency)
// without creating unbounded duplicate rows on provider retries.
// Returns HTTP 200 ONLY after the error record is reliably persisted in ecom_webhook_events;
// returns HTTP 503 if persistence fails so the provider retries and no order info is lost.
// deno-lint-ignore no-explicit-any
async function respondPermanentOrderError(admin: any, params: {
  shopId: string;
  integrationId: string;
  provider: "shopify" | "woocommerce";
  topic: string;
  externalOrderId: string;
  reason: "currency_mismatch" | "missing_currency" | "invalid_currency";
  errorMessage: string;
  expectedCurrency: string;
  receivedCurrency: string | null;
}): Promise<Response> {
  const { data: priorErr, error: priorLookupErr } = await admin
    .from("ecom_webhook_events")
    .select("id")
    .eq("shop_id", params.shopId)
    .eq("provider", params.provider)
    .eq("external_order_id", params.externalOrderId)
    .eq("status", "error")
    .eq("error_message", params.errorMessage.slice(0, 400))
    .limit(1)
    .maybeSingle();

  if (priorLookupErr) {
    console.error("[ecom-webhook] prior error lookup failed:", priorLookupErr);
    return json({ error: "webhook_event_log_failed" }, 503);
  }

  if (priorErr?.id) {
    // Already recorded for this exact order + reason; avoid flooding ecom_webhook_events on redelivery.
    const nowIso = new Date().toISOString();
    await admin.from("shop_integrations").update({
      last_event_at: nowIso,
      last_error: params.errorMessage.slice(0, 400),
      updated_at: nowIso,
    }).eq("id", params.integrationId);
    return json({
      ok: false,
      skipped: true,
      duplicate: true,
      reason: params.reason,
      expected_currency: params.expectedCurrency,
      received_currency: params.receivedCurrency,
    }, 200);
  }

  const persisted = await logWebhookEvent(admin, {
    shopId: params.shopId,
    integrationId: params.integrationId,
    provider: params.provider,
    topic: params.topic,
    externalOrderId: params.externalOrderId,
    status: "error",
    errorMessage: params.errorMessage,
  });

  if (!persisted.ok) {
    return json({ error: "webhook_event_log_failed" }, 503);
  }

  return json({
    ok: false,
    skipped: true,
    reason: params.reason,
    expected_currency: params.expectedCurrency,
    received_currency: params.receivedCurrency,
  }, 200);
}

// deno-lint-ignore no-explicit-any
async function issueReceiptForOrder(
  admin: any,
  shop: Record<string, unknown>,
  order: NormalizedOrder,
  provider: "shopify" | "woocommerce",
) {
  // Fast-path idempotency check
  const { data: existing } = await admin
    .from("business_receipts")
    .select("id, receipt_number")
    .eq("shop_id", shop.id)
    .eq("idempotency_key", order.idempotency_key)
    .maybeSingle();

  if (existing?.id) {
    return { ok: true as const, duplicate: true, receipt_number: Number(existing.receipt_number) };
  }

  const shopCurrency = normalizeShopCurrency(shop.currency);
  const providerLabel = provider === "shopify" ? "Shopify" : "WooCommerce";
  if (order.currency_error === "missing_currency") {
    return {
      ok: false as const,
      permanent: true as const,
      reason: "missing_currency" as const,
      expected_currency: shopCurrency,
      received_currency: null,
      error: `Missing order currency in ${providerLabel} order ${order.external_order_id} (business currency ${shopCurrency}). No receipt was issued.`,
    };
  }
  if (order.currency_error === "invalid_currency" || !order.currency) {
    return {
      ok: false as const,
      permanent: true as const,
      reason: "invalid_currency" as const,
      expected_currency: shopCurrency,
      received_currency: null,
      error: `Invalid order currency in ${providerLabel} order ${order.external_order_id} (business currency ${shopCurrency}). No receipt was issued.`,
    };
  }
  if (order.currency !== shopCurrency) {
    return {
      ok: false as const,
      permanent: true as const,
      reason: "currency_mismatch" as const,
      expected_currency: shopCurrency,
      received_currency: order.currency,
      error: `Currency mismatch: order currency ${order.currency} does not match business currency ${shopCurrency}. No receipt was issued.`,
    };
  }
  const validatedCurrency = order.currency;

  const computedItems = order.items.map((it, index) => {
    const qty = it.qty;
    const vatRate = Math.min(100, Math.max(0, it.vat_rate));
    const discount = Math.min(100, Math.max(0, it.discount));
    let unitPrice = it.unit_price;
    let netTotal: number;
    let vatAmount: number;
    let grossTotal: number;

    if (it.price_incl_vat && vatRate > 0 && unitPrice > 0) {
      const rawEntered = unitPrice;
      unitPrice = Math.round((rawEntered / (1 + vatRate / 100)) * 10000) / 10000;
      const baseGross = round2(qty * rawEntered);
      const grossDiscount = round2(baseGross * (discount / 100));
      grossTotal = round2(baseGross - grossDiscount);
      netTotal = round2(grossTotal / (1 + vatRate / 100));
      vatAmount = round2(grossTotal - netTotal);
    } else {
      const baseTotal = round2(qty * unitPrice);
      const discountAmt = round2(baseTotal * (discount / 100));
      netTotal = round2(baseTotal - discountAmt);
      vatAmount = round2(netTotal * (vatRate / 100));
      grossTotal = round2(netTotal + vatAmount);
    }

    return {
      item_name: it.item_name,
      item_kind: "product",
      external_line_item_id: it.external_line_item_id || null,
      qty,
      unit_price: unitPrice,
      vat_rate: vatRate,
      warranty_months: it.warranty_months,
      warranty_days: 0,
      discount_rate: discount,
      category: null,
      net_total: netTotal,
      vat_amount: vatAmount,
      gross_total: grossTotal,
      sort_order: index,
    };
  });

  const netTotal = round2(computedItems.reduce((s, it) => s + it.net_total, 0));
  const vatAmount = round2(computedItems.reduce((s, it) => s + it.vat_amount, 0));
  const grossTotal = round2(netTotal + vatAmount);

  const hasEmail = order.customer_email.length > 0;
  const hasPhone = order.customer_phone.length > 0;
  const isWalkIn = !hasEmail && !hasPhone;

  let matchedProfile: { id: string; email: string | null; phone: string | null } | null = null;
  if (!isWalkIn) {
    const res = await admin.rpc("find_profile_by_contact", {
      p_email: hasEmail ? order.customer_email : null,
      p_phone: hasPhone ? order.customer_phone : null,
    });
    if (!res.error) {
      const rows = Array.isArray(res.data) ? res.data : (res.data ? [res.data] : []);
      if (rows.length > 0 && rows[0]?.id) {
        matchedProfile = {
          id: String(rows[0].id),
          email: rows[0].email ? String(rows[0].email).trim().toLowerCase() : null,
          phone: rows[0].phone ? String(rows[0].phone).trim() : null,
        };
      }
    }
  }

  const status = (!isWalkIn && matchedProfile) ? "verified" : "pending";
  const customerUserId = isWalkIn ? null : (matchedProfile?.id || null);
  const resolvedEmail = isWalkIn ? null : ((matchedProfile?.email || order.customer_email).trim().toLowerCase() || null);
  const resolvedPhone = isWalkIn ? null : ((matchedProfile?.phone || order.customer_phone).trim() || null);

  if (!shop.private_key) {
    return { ok: false, error: "shop_key_missing" };
  }

  const { data: allocatedNumber, error: allocError } = await admin.rpc("allocate_receipt_number");
  const receiptNumber = Number(allocatedNumber);
  if (allocError || !Number.isFinite(receiptNumber) || receiptNumber <= 0) {
    return { ok: false, error: "allocate_number_failed" };
  }

  const { data: resolvedProfile, error: profErr } = await admin.rpc(
    "resolve_shop_receipt_profile",
    { p_shop_id: shop.id, p_location_id: null },
  );
  if (profErr || !resolvedProfile?.seller_snapshot) {
    return { ok: false, error: "resolve_profile_failed" };
  }
  const sellerSnapshot = resolvedProfile.seller_snapshot as Record<string, unknown>;
  const resolvedReplyTo: string | null = typeof resolvedProfile.public_email === "string" && resolvedProfile.public_email.trim()
    ? resolvedProfile.public_email.trim()
    : null;
  const resolvedPublicPhone: string | null = typeof resolvedProfile.public_phone === "string" && resolvedProfile.public_phone.trim()
    ? resolvedProfile.public_phone.trim()
    : null;
  const targetSigVersion: 3 | 4 = Deno.env.get("RECEIPT_SIG_VERSION") === "3" ? 3 : 4;

  const snapshotWarrantyTerms = normalizeWarrantyTerms(shop.warranty_terms);
  const privateKey = await importPrivateKey(String(shop.private_key));
  const sigItems = computedItems.map((it) => ({
    itemName: it.item_name,
    itemKind: it.item_kind,
    qty: it.qty,
    unitPrice: it.unit_price,
    discountRate: it.discount_rate,
    vatRate: it.vat_rate,
    warrantyMonths: it.warranty_months,
    warrantyDays: it.warranty_days,
    netTotal: it.net_total,
    vatAmount: it.vat_amount,
  }));
  const signData = targetSigVersion === 4
    ? buildSignaturePayloadV4({
        taxId: null,
        receiptNumber,
        currency: validatedCurrency,
        posSerial: null,
        paymentMethod: "online",
        purchaseDate: order.purchase_date,
        items: sigItems,
        netTotal,
        vatAmount,
        grossTotal,
        warrantyTerms: snapshotWarrantyTerms,
        sellerSnapshotHash: await hashSellerSnapshot(sellerSnapshot),
      })
    : buildSignaturePayloadV3({
        taxId: shop.tax_id,
        receiptNumber,
        currency: validatedCurrency,
        posSerial: null,
        paymentMethod: "online",
        purchaseDate: order.purchase_date,
        items: sigItems,
        netTotal,
        vatAmount,
        grossTotal,
        warrantyTerms: snapshotWarrantyTerms,
      });
  const fiscalSignature = await signPayload(signData, privateKey);

  let shortCode = generateShortCode(10);
  const claimToken = status === "pending" ? generateClaimToken(24) : null;

  const issueParams = {
    p_shop_id: shop.id,
    p_customer_email: resolvedEmail,
    p_net_total: netTotal,
    p_vat_amount: vatAmount,
    p_gross_total: grossTotal,
    p_purchase_date: order.purchase_date,
    p_payment_method: "online",
    p_status: status,
    p_fiscal_hash: fiscalSignature,
    p_shop_name: shop.shop_name,
    p_tax_id: targetSigVersion === 4 ? null : (shop.tax_id ?? null),
    p_address: (resolvedProfile.address as string | null) ?? shop.address,
    p_logo_path: shop.logo_path,
    p_country: (resolvedProfile.country as string | null) ?? shop.country,
    p_currency: validatedCurrency,
    p_pos_terminal_id: null,
    p_pos_serial: null,
    p_items: computedItems,
    p_receipt_number: receiptNumber,
    p_sig_version: targetSigVersion,
    p_idempotency_key: order.idempotency_key,
    p_customer_phone: resolvedPhone,
    p_customer_user_id: customerUserId,
    p_short_code: shortCode,
    p_claim_token: claimToken,
    p_external_order_id: order.external_order_id,
    p_warranty_terms: snapshotWarrantyTerms,
    p_location_id: (resolvedProfile.location_id as string | null) ?? null,
    p_issued_by_user_id: null,
    p_issued_by_name: provider === "shopify" ? "Shopify" : (provider === "woocommerce" ? "WooCommerce" : "Webhook"),
    p_issued_by_role: "webhook",
    p_location_phone: resolvedPublicPhone,
    p_location_email: resolvedReplyTo,
    p_seller_snapshot: targetSigVersion === 4 ? sellerSnapshot : null,
  };

  let { data: result, error: rpcError } = await admin.rpc("issue_business_receipt", issueParams);

  if (rpcError && String(rpcError.code || "") === "23505" && String(rpcError.message || "").includes("short_code")) {
    shortCode = generateShortCode(10);
    issueParams.p_short_code = shortCode;
    ({ data: result, error: rpcError } = await admin.rpc("issue_business_receipt", issueParams));
  }

  if (rpcError && String(rpcError.code || "") === "23505") {
    const { data: dup } = await admin
      .from("business_receipts")
      .select("receipt_number")
      .eq("shop_id", shop.id)
      .eq("idempotency_key", order.idempotency_key)
      .maybeSingle();
    return { ok: true, duplicate: true, receipt_number: Number(dup?.receipt_number || 0) };
  }

  if (rpcError || !result?.id) {
    if (isCurrencyMismatchRpcError(rpcError)) {
      const freshCurrency = await fetchFreshShopCurrency(admin, String(shop.id), shopCurrency);
      return {
        ok: false as const,
        permanent: true as const,
        reason: "currency_mismatch" as const,
        expected_currency: freshCurrency,
        received_currency: validatedCurrency,
        error: `Currency mismatch: order currency ${validatedCurrency} does not match business currency ${freshCurrency}. No receipt was issued.`,
      };
    }
    return { ok: false as const, permanent: false as const, error: rpcError?.message || "issue_failed" };
  }

  const finalShortCode = (result.short_code as string | null) ?? shortCode;
  const finalReceiptNumber = Number(result.receipt_number || receiptNumber);
  if (resolvedEmail) {
    await sendReceiptEmailWithQuota(admin, {
      shopId: String(shop.id),
      shopName: String(shop.shop_name || "Merchant"),
      shopCountry: shop.country ? String(shop.country) : null,
      shopLogoPath: shop.logo_path ? String(shop.logo_path) : null,
      dailyEmailLimit: typeof shop.daily_email_limit === "number" ? shop.daily_email_limit : null,
      warrantyTerms: snapshotWarrantyTerms,
      replyTo: resolvedReplyTo,
      toEmail: resolvedEmail,
      receiptNumber: finalReceiptNumber,
      currency: validatedCurrency,
      grossTotal,
      purchaseDate: order.purchase_date,
      shortCode: finalShortCode,
      claimToken,
      items: computedItems,
    });
  }

  return { ok: true, duplicate: false, receipt_number: finalReceiptNumber };
}

// deno-lint-ignore no-explicit-any
async function applyOrderLifecycle(
  admin: any,
  shop: Record<string, unknown>,
  externalOrderId: string,
  preferredAction: "void" | "refund",
  reason: string,
  shopifyRefundPayload?: Record<string, unknown> | null,
  refundEventId?: string | null,
) {
  const { data: rec } = await admin
    .from("business_receipts")
    .select("id, receipt_number, lifecycle_status, gross_total, refunded_amount")
    .eq("shop_id", shop.id)
    .eq("external_order_id", externalOrderId)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();

  if (!rec?.id) {
    return { ok: true, status: "ignored" as const, reason: "receipt_not_found" };
  }
  if (rec.lifecycle_status === "voided" || rec.lifecycle_status === "refunded") {
    return { ok: true, status: "duplicate" as const, receipt_number: Number(rec.receipt_number) };
  }

  let refundItemsParam: Array<{ item_id: string; qty: number }> | null = null;
  if (preferredAction === "refund" && shopifyRefundPayload) {
    const rawRefundLines = Array.isArray(shopifyRefundPayload.refund_line_items)
      ? (shopifyRefundPayload.refund_line_items as Array<Record<string, unknown>>)
      : [];

    if (rawRefundLines.length > 0) {
      const { data: dbItems } = await admin
        .from("receipt_items")
        .select("id, item_name, external_line_item_id, qty, refunded_qty")
        .eq("receipt_id", rec.id)
        .order("sort_order", { ascending: true });

      const remainingByItem = new Map<string, number>();
      const itemList = Array.isArray(dbItems) ? dbItems : [];
      for (const di of itemList) {
        remainingByItem.set(String(di.id), Math.max(0, Number(di.qty || 0) - Number(di.refunded_qty || 0)));
      }

      const matched: Array<{ item_id: string; qty: number }> = [];
      for (const rli of rawRefundLines) {
        const reqQty = Math.max(0, Math.trunc(Number(rli?.quantity ?? 0) || 0));
        if (reqQty <= 0) continue;
        const li = (rli?.line_item && typeof rli.line_item === "object")
          ? (rli.line_item as Record<string, unknown>)
          : {};
        const extLineId = String(rli?.line_item_id ?? li.id ?? "").trim();
        const nameNorm = String(li.name || li.title || "").trim().slice(0, 200).toLowerCase();

        let toAllocate = reqQty;

        // 1. Primary match: exact Shopify line_item_id
        if (extLineId) {
          for (const di of itemList) {
            if (toAllocate <= 0) break;
            if (String(di.external_line_item_id || "").trim() !== extLineId) continue;
            const rem = remainingByItem.get(String(di.id)) || 0;
            if (rem <= 0) continue;
            const take = Math.min(rem, toAllocate);
            matched.push({ item_id: String(di.id), qty: take });
            remainingByItem.set(String(di.id), rem - take);
            toAllocate -= take;
          }
        }

        // 2. Fallback for legacy receipts issued without external_line_item_id
        if (toAllocate > 0 && nameNorm) {
          for (const di of itemList) {
            if (toAllocate <= 0) break;
            if (extLineId && String(di.external_line_item_id || "").trim()) continue;
            const diName = String(di.item_name || "").trim().toLowerCase();
            if (diName !== nameNorm) continue;
            const rem = remainingByItem.get(String(di.id)) || 0;
            if (rem <= 0) continue;
            const take = Math.min(rem, toAllocate);
            matched.push({ item_id: String(di.id), qty: take });
            remainingByItem.set(String(di.id), rem - take);
            toAllocate -= take;
          }
        }
      }

      if (matched.length === 0) {
        return { ok: true, status: "ignored" as const, reason: "refund_items_already_refunded_or_unmatched", receipt_number: Number(rec.receipt_number) };
      }
      refundItemsParam = matched;
    } else {
      // No line items in Shopify refund (e.g. shipping-only or goodwill credit):
      // Only treat as full refund if refunded transaction amount covers remaining gross total.
      const txns = Array.isArray(shopifyRefundPayload.transactions)
        ? (shopifyRefundPayload.transactions as Array<Record<string, unknown>>)
        : [];
      const refundedSum = txns
        .filter((t) => String(t?.kind || "").toLowerCase() === "refund" && String(t?.status || "").toLowerCase() === "success")
        .reduce((acc, t) => acc + Math.max(0, Number(t?.amount ?? 0) || 0), 0);
      const remainingGross = Math.max(0, Number(rec.gross_total || 0) - Number(rec.refunded_amount || 0));
      if (remainingGross > 0 && refundedSum + 0.02 < remainingGross) {
        return { ok: true, status: "ignored" as const, reason: "non_item_partial_refund", receipt_number: Number(rec.receipt_number) };
      }
    }
  }

  let actionToRun: "void" | "refund" = preferredAction;
  const cleanEventId = typeof refundEventId === "string" && refundEventId.trim() ? refundEventId.trim().slice(0, 160) : null;

  if (actionToRun === "refund" && cleanEventId) {
    const { data: rfData, error: rfErr } = await admin.rpc("api_refund_once", {
      p_shop_id: shop.id,
      p_actor_id: shop.owner_id,
      p_receipt_id: rec.id,
      p_reason: reason.slice(0, 300),
      p_items: refundItemsParam,
      p_event_id: cleanEventId,
    });
    if (rfErr) {
      return { ok: false, error: rfErr.message || "lifecycle_failed", receipt_number: Number(rec.receipt_number) };
    }
    if (rfData && typeof rfData === "object" && (rfData as Record<string, unknown>).idempotent_replay === true) {
      return { ok: true, status: "duplicate" as const, receipt_number: Number(rec.receipt_number) };
    }
    return { ok: true, status: "processed" as const, receipt_number: Number(rec.receipt_number) };
  }

  let { error: lcErr } = await admin.rpc("api_change_receipt_lifecycle", {
    p_shop_id: shop.id,
    p_actor_id: shop.owner_id,
    p_receipt_id: rec.id,
    p_action: actionToRun,
    p_reason: reason.slice(0, 300),
    p_items: refundItemsParam,
  });

  // If void fails (e.g. > 24h window expired), gracefully fall back to full refund
  if (lcErr && actionToRun === "void") {
    actionToRun = "refund";
    ({ error: lcErr } = await admin.rpc("api_change_receipt_lifecycle", {
      p_shop_id: shop.id,
      p_actor_id: shop.owner_id,
      p_receipt_id: rec.id,
      p_action: "refund",
      p_reason: reason.slice(0, 300),
      p_items: null,
    }));
  }

  if (lcErr) {
    return { ok: false, error: lcErr.message || "lifecycle_failed", receipt_number: Number(rec.receipt_number) };
  }

  return { ok: true, status: "processed" as const, receipt_number: Number(rec.receipt_number) };
}

Deno.serve(async (req: Request) => {
  if (req.method !== "POST") {
    return json({ error: "method_not_allowed" }, 405);
  }

  const url = new URL(req.url);
  const route = extractProviderAndToken(url);
  if (!route) {
    return json({ error: "invalid_webhook_url" }, 404);
  }

  const admin = createClient(SUPABASE_URL, SERVICE_ROLE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const { data: integration, error: intErr } = await admin
    .from("shop_integrations")
    .select("id, shop_id, provider, signing_secret, default_warranty_months, is_active")
    .eq("provider", route.provider)
    .eq("webhook_token", route.token)
    .maybeSingle();

  if (intErr || !integration?.id) {
    return json({ error: "integration_not_found" }, 404);
  }

  const MAX_WEBHOOK_BODY_BYTES = 512 * 1024; // 512 KB cap
  const contentLengthHeader = Number(req.headers.get("content-length") || "0");
  if (Number.isFinite(contentLengthHeader) && contentLengthHeader > MAX_WEBHOOK_BODY_BYTES) {
    return json({ error: "payload_too_large" }, 413);
  }

  let rawBody = "";
  if (req.body) {
    const reader = req.body.getReader();
    const chunks: Uint8Array[] = [];
    let totalBytes = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        totalBytes += value.byteLength;
        if (totalBytes > MAX_WEBHOOK_BODY_BYTES) {
          try { await reader.cancel(); } catch (_) {}
          return json({ error: "payload_too_large" }, 413);
        }
        chunks.push(value);
      }
    }
    const merged = new Uint8Array(totalBytes);
    let offset = 0;
    for (const c of chunks) {
      merged.set(c, offset);
      offset += c.byteLength;
    }
    rawBody = new TextDecoder().decode(merged);
  }

  // WooCommerce sends an unsigned form-urlencoded ping (`webhook_id=123`) when saving a webhook
  const contentType = (req.headers.get("content-type") || "").toLowerCase();
  if (
    route.provider === "woocommerce" &&
    (contentType.includes("application/x-www-form-urlencoded") || /^webhook_id=\d+/.test(rawBody.trim()))
  ) {
    return json({ ok: true, ping: true }, 200);
  }

  if (!integration.is_active) {
    return json({ ok: true, ignored: "integration_paused" }, 200);
  }

  const clientIp = extractClientIp(req) || "unknown";
  const { data: rlAllowed, error: rlErr } = await admin.rpc("check_and_log_rate_limit", {
    p_bucket: "ecom_webhook",
    p_subject: `${integration.id}:${clientIp}`,
    p_limit: 120,
    p_window: "00:01:00",
  });
  if (rlErr) {
    console.error("[ecom-webhook] rate limit check failed:", rlErr.message);
    return json({ error: "service_unavailable" }, 503);
  }
  if (rlAllowed === false) {
    return json({ error: "rate_limited" }, 429);
  }

  const topic = route.provider === "shopify"
    ? (req.headers.get("x-shopify-topic") || "unknown").trim().toLowerCase()
    : (req.headers.get("x-wc-webhook-topic") || "unknown").trim().toLowerCase();

  const signingSecret = String(integration.signing_secret || "").trim();
  if (!signingSecret) {
    await logWebhookEvent(admin, {
      shopId: integration.shop_id,
      integrationId: integration.id,
      provider: route.provider,
      topic,
      status: "error",
      errorMessage: "Signing secret is not configured in Valuon",
    });
    return json({ error: "signing_secret_not_configured" }, 503);
  }

  const incomingSig = route.provider === "shopify"
    ? (req.headers.get("x-shopify-hmac-sha256") || "").trim()
    : (req.headers.get("x-wc-webhook-signature") || "").trim();

  const expectedSig = await computeHmacSha256Base64(signingSecret, rawBody);
  if (!incomingSig || !timingSafeEqual(incomingSig, expectedSig)) {
    const { data: logAllowed } = await admin.rpc("check_and_log_rate_limit", {
      p_bucket: "ecom_webhook_bad_sig",
      p_subject: String(integration.id),
      p_limit: 10,
      p_window: "00:05:00",
    });
    if (logAllowed !== false) {
      await logWebhookEvent(admin, {
        shopId: integration.shop_id,
        integrationId: integration.id,
        provider: route.provider,
        topic,
        status: "error",
        errorMessage: "Invalid HMAC signature (check Signing Secret)",
      });
    }
    return json({ error: "invalid_signature" }, 401);
  }

  let payload: Record<string, unknown>;
  try {
    payload = JSON.parse(rawBody);
  } catch {
    await logWebhookEvent(admin, {
      shopId: integration.shop_id,
      integrationId: integration.id,
      provider: route.provider,
      topic,
      status: "error",
      errorMessage: "Invalid JSON payload",
    });
    return json({ error: "invalid_json" }, 400);
  }

  const { data: shop, error: shopErr } = await admin
    .from("shops")
    .select("id, owner_id, shop_name, tax_id, address, country, currency, default_vat_rate, logo_path, contact_email, daily_email_limit, warranty_terms, private_key")
    .eq("id", integration.shop_id)
    .maybeSingle();

  if (shopErr || !shop?.id || !shop.owner_id) {
    return json({ error: "shop_not_found" }, 404);
  }

  const shopDefaultVat = Number(shop.default_vat_rate ?? 0);
  const defaultWarranty = Math.max(0, Math.min(120, Number(integration.default_warranty_months ?? 24) || 0));

  try {
    // === SHOPIFY ===
    if (route.provider === "shopify") {
      if (topic === "orders/paid" || (topic === "orders/create" && payload.financial_status === "paid")) {
        const order = parseShopifyOrder(payload, shopDefaultVat, defaultWarranty);
        if (!order) {
          await logWebhookEvent(admin, {
            shopId: shop.id,
            integrationId: integration.id,
            provider: "shopify",
            topic,
            status: "ignored",
            errorMessage: "Order has no line items",
          });
          return json({ ok: true, ignored: true }, 200);
        }
        const res = await issueReceiptForOrder(admin, shop, order, "shopify");
        if (!res.ok) {
          if (res.permanent) {
            return await respondPermanentOrderError(admin, {
              shopId: String(shop.id),
              integrationId: String(integration.id),
              provider: "shopify",
              topic,
              externalOrderId: order.external_order_id,
              reason: res.reason,
              errorMessage: res.error,
              expectedCurrency: res.expected_currency,
              receivedCurrency: res.received_currency,
            });
          }
          await logWebhookEvent(admin, {
            shopId: shop.id,
            integrationId: integration.id,
            provider: "shopify",
            topic,
            externalOrderId: order.external_order_id,
            status: "error",
            errorMessage: res.error,
          });
          return json({ error: res.error }, 500);
        }
        await logWebhookEvent(admin, {
          shopId: shop.id,
          integrationId: integration.id,
          provider: "shopify",
          topic,
          externalOrderId: order.external_order_id,
          status: res.duplicate ? "duplicate" : "processed",
          receiptNumber: res.receipt_number,
        });
        return json({ ok: true, receipt_number: res.receipt_number, duplicate: res.duplicate }, 200);
      }

      if (topic === "refunds/create") {
        const orderId = payload.order_id ? String(payload.order_id).trim() : "";
        if (!orderId) return json({ ok: true, ignored: true }, 200);
        const extId = `shopify:${orderId}`;
        const refundId = payload.id ? String(payload.id).trim() : "";
        const webhookId = (req.headers.get("x-shopify-webhook-id") || "").trim();
        const refundEventId = refundId
          ? `shopify:refund:${refundId}`
          : (webhookId ? `shopify:webhook:${webhookId}` : null);
        const note = typeof payload.note === "string" && payload.note.trim() ? payload.note.trim() : "Refunded in Shopify";
        const lc = await applyOrderLifecycle(admin, shop, extId, "refund", note, payload, refundEventId);
        await logWebhookEvent(admin, {
          shopId: shop.id,
          integrationId: integration.id,
          provider: "shopify",
          topic,
          externalOrderId: extId,
          status: lc.ok ? lc.status : "error",
          receiptNumber: lc.receipt_number ?? null,
          errorMessage: lc.ok ? null : lc.error,
        });
        return json({ ok: lc.ok, status: lc.ok ? lc.status : "error", receipt_number: lc.receipt_number ?? null }, lc.ok ? 200 : 500);
      }

      if (topic === "orders/cancelled") {
        const orderId = payload.id ? String(payload.id).trim() : "";
        if (!orderId) return json({ ok: true, ignored: true }, 200);
        const extId = `shopify:${orderId}`;
        const reason = typeof payload.cancel_reason === "string" && payload.cancel_reason.trim()
          ? `Shopify cancelled: ${payload.cancel_reason.trim()}`
          : "Order cancelled in Shopify";
        const lc = await applyOrderLifecycle(admin, shop, extId, "void", reason);
        await logWebhookEvent(admin, {
          shopId: shop.id,
          integrationId: integration.id,
          provider: "shopify",
          topic,
          externalOrderId: extId,
          status: lc.ok ? lc.status : "error",
          receiptNumber: lc.receipt_number ?? null,
          errorMessage: lc.ok ? null : lc.error,
        });
        return json({ ok: lc.ok, status: lc.ok ? lc.status : "error", receipt_number: lc.receipt_number ?? null }, lc.ok ? 200 : 500);
      }

      await logWebhookEvent(admin, {
        shopId: shop.id,
        integrationId: integration.id,
        provider: "shopify",
        topic,
        status: "ignored",
      });
      return json({ ok: true, ignored: true }, 200);
    }

    // === WOOCOMMERCE ===
    const wcOrderId = payload.id ? String(payload.id).trim() : "";
    const wcStatus = typeof payload.status === "string" ? payload.status.trim().toLowerCase() : "";
    const wcExtId = wcOrderId ? `wc:${wcOrderId}` : null;

    if (wcStatus === "processing" || wcStatus === "completed") {
      const order = parseWooCommerceOrder(payload, shopDefaultVat, defaultWarranty);
      if (!order) {
        await logWebhookEvent(admin, {
          shopId: shop.id,
          integrationId: integration.id,
          provider: "woocommerce",
          topic,
          externalOrderId: wcExtId,
          status: "ignored",
          errorMessage: "Order has no line items",
        });
        return json({ ok: true, ignored: true }, 200);
      }
      const res = await issueReceiptForOrder(admin, shop, order, "woocommerce");
      if (!res.ok) {
        if (res.permanent) {
          return await respondPermanentOrderError(admin, {
            shopId: String(shop.id),
            integrationId: String(integration.id),
            provider: "woocommerce",
            topic,
            externalOrderId: order.external_order_id,
            reason: res.reason,
            errorMessage: res.error,
            expectedCurrency: res.expected_currency,
            receivedCurrency: res.received_currency,
          });
        }
        await logWebhookEvent(admin, {
          shopId: shop.id,
          integrationId: integration.id,
          provider: "woocommerce",
          topic,
          externalOrderId: order.external_order_id,
          status: "error",
          errorMessage: res.error,
        });
        return json({ error: res.error }, 500);
      }
      await logWebhookEvent(admin, {
        shopId: shop.id,
        integrationId: integration.id,
        provider: "woocommerce",
        topic,
        externalOrderId: order.external_order_id,
        status: res.duplicate ? "duplicate" : "processed",
        receiptNumber: res.receipt_number,
      });
      return json({ ok: true, receipt_number: res.receipt_number, duplicate: res.duplicate }, 200);
    }

    if (wcStatus === "refunded" && wcExtId) {
      const lc = await applyOrderLifecycle(admin, shop, wcExtId, "refund", "Refunded in WooCommerce");
      await logWebhookEvent(admin, {
        shopId: shop.id,
        integrationId: integration.id,
        provider: "woocommerce",
        topic,
        externalOrderId: wcExtId,
        status: lc.ok ? lc.status : "error",
        receiptNumber: lc.receipt_number ?? null,
        errorMessage: lc.ok ? null : lc.error,
      });
      return json({ ok: lc.ok, status: lc.ok ? lc.status : "error", receipt_number: lc.receipt_number ?? null }, lc.ok ? 200 : 500);
    }

    if ((wcStatus === "cancelled" || topic === "order.deleted") && wcExtId) {
      const lc = await applyOrderLifecycle(admin, shop, wcExtId, "void", "Order cancelled in WooCommerce");
      await logWebhookEvent(admin, {
        shopId: shop.id,
        integrationId: integration.id,
        provider: "woocommerce",
        topic,
        externalOrderId: wcExtId,
        status: lc.ok ? lc.status : "error",
        receiptNumber: lc.receipt_number ?? null,
        errorMessage: lc.ok ? null : lc.error,
      });
      return json({ ok: lc.ok, status: lc.ok ? lc.status : "error", receipt_number: lc.receipt_number ?? null }, lc.ok ? 200 : 500);
    }

    await logWebhookEvent(admin, {
      shopId: shop.id,
      integrationId: integration.id,
      provider: "woocommerce",
      topic,
      externalOrderId: wcExtId,
      status: "ignored",
    });
    return json({ ok: true, ignored: true }, 200);
  } catch (err) {
    console.error("[ecom-webhook] unexpected error:", err);
    await logWebhookEvent(admin, {
      shopId: shop.id,
      integrationId: integration.id,
      provider: route.provider,
      topic,
      status: "error",
      errorMessage: err instanceof Error ? err.message : "unexpected_error",
    });
    return json({ error: "server_error" }, 500);
  }
});
