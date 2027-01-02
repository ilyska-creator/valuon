// supabase/functions/v1-receipts/index.ts
//
// Public REST API v1 for Valuon merchants (authenticated via Shop API Keys: vl_live_...).
// Endpoints (via /api/v1/receipts or /functions/v1/v1-receipts):
//   POST   /                  — Issue a cryptographically signed (Ed25519 v2) receipt
//   GET    /                  — List recent receipts or query by ?id=, ?external_order_id=, ?receipt_number=
//   GET    /:id               — Get a single receipt by UUID
//   POST   /:id/void          — Void a receipt (within 24h window)
//   POST   /:id/refund        — Full or partial refund of a receipt
//   POST   /void | /refund    — Void/refund by { receipt_id } or { external_order_id } in body

import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.49.1";
import {
  buildSignaturePayloadV3,
  buildSignaturePayloadV4,
  hashSellerSnapshot,
  normalizeWarrantyTerms,
} from "../_shared/receipt-signature.ts";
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
const APP_BASE_URL = (Deno.env.get("APP_BASE_URL") || "https://valuon.online").replace(/\/+$/, "");

const CORS_HEADERS: Record<string, string> = {
  "Access-Control-Allow-Origin": APP_BASE_URL,
  "Access-Control-Allow-Headers": "authorization, x-api-key, content-type, idempotency-key",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Vary": "Origin",
};

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...CORS_HEADERS,
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });
}

async function sha256Hex(input: string): Promise<string> {
  const bytes = new TextEncoder().encode(input);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

function base64ToArrayBuffer(base64: string): ArrayBuffer {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes.buffer;
}

function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let binary = "";
  for (let i = 0; i < bytes.byteLength; i++) binary += String.fromCharCode(bytes[i]);
  return btoa(binary);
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

function generateClaimToken(bytesLen = 24): string {
  const bytes = new Uint8Array(bytesLen);
  crypto.getRandomValues(bytes);
  let bin = "";
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

const SHORT_CODE_ALPHABET = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
function generateShortCode(len = 10): string {
  const bytes = new Uint8Array(len);
  crypto.getRandomValues(bytes);
  let out = "";
  for (let i = 0; i < len; i++) {
    out += SHORT_CODE_ALPHABET[bytes[i] % SHORT_CODE_ALPHABET.length];
  }
  return out;
}

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const E164_REGEX = /^\+[1-9]\d{6,14}$/;
const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const IDEMPOTENCY_KEY_REGEX = /^[A-Za-z0-9_.:-]{8,128}$/;
const ISO_PURCHASE_DATE_REGEX =
  /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})?)?$/;
const ALLOWED_PAYMENT_METHODS = new Set([
  "card",
  "cash",
  "transfer",
  "bank_transfer",
  "online",
  "other",
]);
const MAX_ITEMS = 200;
const MAX_ITEM_NAME_LEN = 200;
const MAX_CATEGORY_LEN = 100;
const MAX_QTY = 10_000;
const MAX_UNIT_PRICE = 10_000_000;
const MAX_WARRANTY_MONTHS = 1200;
const MAX_FUTURE_PURCHASE_MS = 24 * 60 * 60 * 1000;

function isValidPurchaseDate(raw: string, nowMs: number = Date.now()): boolean {
  const m = raw.match(ISO_PURCHASE_DATE_REGEX);
  if (!m) return false;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  if (year < 2000 || month < 1 || month > 12 || day < 1 || day > 31) return false;
  const dt = new Date(Date.UTC(year, month - 1, day));
  if (dt.getUTCFullYear() !== year || dt.getUTCMonth() !== month - 1 || dt.getUTCDate() !== day) {
    return false;
  }
  const hour = m[4] !== undefined ? Number(m[4]) : 0;
  const minute = m[5] !== undefined ? Number(m[5]) : 0;
  const second = m[6] !== undefined ? Number(m[6]) : 0;
  if (hour > 23 || minute > 59 || second > 59) return false;
  const parsedMs = m[7]
    ? Date.parse(raw)
    : Date.UTC(year, month - 1, day, hour, minute, second);
  if (!Number.isFinite(parsedMs)) return false;
  if (parsedMs > nowMs + MAX_FUTURE_PURCHASE_MS) return false;
  return true;
}

function buildPublicUrls(shortCode: string | null, claimToken: string | null) {
  if (!shortCode) return { verify_url: null, claim_url: null };
  const verifyUrl = `${APP_BASE_URL}/r/${encodeURIComponent(shortCode)}`;
  const claimUrl = claimToken
    ? `${verifyUrl}#c=${encodeURIComponent(claimToken)}`
    : null;
  return { verify_url: verifyUrl, claim_url: claimUrl };
}

function formatReceiptResponse(row: Record<string, unknown>, extra?: Record<string, unknown>) {
  const shortCode = typeof row.short_code === "string" ? row.short_code : null;
  const claimToken = typeof row.claim_token === "string" ? row.claim_token : null;
  const { verify_url, claim_url } = buildPublicUrls(shortCode, claimToken);
  return {
    id: row.id,
    receipt_number: row.receipt_number,
    external_order_id: row.external_order_id ?? null,
    status: row.status,
    lifecycle_status: row.lifecycle_status ?? "active",
    customer_email: row.customer_email ?? null,
    customer_phone: row.customer_phone ?? null,
    net_total: Number(row.net_total),
    vat_amount: Number(row.vat_amount),
    gross_total: Number(row.gross_total),
    refunded_amount: Number(row.refunded_amount ?? 0),
    currency: row.currency ?? null,
    purchase_date: row.purchase_date ?? null,
    payment_method: row.payment_method ?? null,
    short_code: shortCode,
    verify_url,
    claim_url,
    claim_expires_at: row.claim_expires_at ?? null,
    ...(row.receipt_items ? { items: row.receipt_items } : {}),
    ...(extra || {}),
  };
}

function extractSubpath(url: URL): string[] {
  const raw = url.pathname.replace(/\/+$/, "");
  const match = raw.match(/(?:\/functions\/v1\/v1-receipts|\/v1-receipts|\/api\/v1\/receipts)(?:\/(.*))?$/);
  const tail = match?.[1] || "";
  return tail ? tail.split("/").filter(Boolean) : [];
}

interface AuthContext {
  keyId: string;
  shopId: string;
  scopes: string[];
  shop: {
    id: string;
    owner_id: string;
    shop_name: string;
    tax_id: string | null;
    address: string | null;
    country: string | null;
    currency: string | null;
    default_vat_rate: number | null;
    logo_path: string | null;
    contact_email: string | null;
    daily_email_limit: number | null;
    warranty_terms: string | null;
    private_key: string | null;
  };
}

async function authenticateApiKey(
  req: Request,
  serviceClient: ReturnType<typeof createClient>,
): Promise<AuthContext | null> {
  const authHeader = (req.headers.get("authorization") || "").trim();
  const xApiKey = (req.headers.get("x-api-key") || "").trim();
  let rawKey = "";
  if (authHeader.toLowerCase().startsWith("bearer ")) {
    rawKey = authHeader.slice(7).trim();
  } else if (xApiKey) {
    rawKey = xApiKey;
  }
  if (!rawKey || !rawKey.startsWith("vl_live_") || rawKey.length < 24 || rawKey.length > 128) {
    return null;
  }

  const keyHash = await sha256Hex(rawKey);
  const { data: keyRow, error: keyErr } = await serviceClient
    .from("shop_api_keys")
    .select("id, shop_id, scopes, revoked_at, last_used_at")
    .eq("key_hash", keyHash)
    .is("revoked_at", null)
    .maybeSingle();

  if (keyErr || !keyRow?.id) return null;

  const { data: shop, error: shopErr } = await serviceClient
    .from("shops")
    .select("id, owner_id, shop_name, tax_id, address, country, currency, default_vat_rate, logo_path, contact_email, daily_email_limit, warranty_terms, private_key")
    .eq("id", keyRow.shop_id)
    .maybeSingle();

  if (shopErr || !shop?.id || !shop.owner_id) return null;

  // Throttle last_used_at updates to once per 60s to avoid unnecessary write load
  const lastUsedMs = keyRow.last_used_at ? Date.parse(String(keyRow.last_used_at)) : 0;
  if (!lastUsedMs || Date.now() - lastUsedMs > 60_000) {
    const touchPromise = serviceClient
      .from("shop_api_keys")
      .update({ last_used_at: new Date().toISOString() })
      .eq("id", keyRow.id)
      .then(() => {});
    const rt = (globalThis as { EdgeRuntime?: { waitUntil?: (p: Promise<unknown>) => void } }).EdgeRuntime;
    if (rt && typeof rt.waitUntil === "function") {
      rt.waitUntil(touchPromise);
    }
  }

  return {
    keyId: String(keyRow.id),
    shopId: String(shop.id),
    scopes: Array.isArray(keyRow.scopes) ? keyRow.scopes.map(String) : ["receipts:write", "receipts:read"],
    shop: shop as AuthContext["shop"],
  };
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: CORS_HEADERS });
  }
  if (req.method !== "GET" && req.method !== "POST") {
    return json({ error: "method_not_allowed" }, 405);
  }

  const serviceClient = createClient(SUPABASE_URL, SERVICE_ROLE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const auth = await authenticateApiKey(req, serviceClient);
  if (!auth) {
    return json({ error: "unauthorized", message: "Valid Shop API key (Bearer vl_live_...) is required." }, 401);
  }

  const clientIp = extractClientIp(req) || "unknown";
  const rlSubject = `${auth.shopId}:${await sha256Hex(clientIp)}`;
  const { data: rlAllowed, error: rlErr } = await serviceClient.rpc("check_and_log_rate_limit", {
    p_bucket: "v1_receipts",
    p_subject: rlSubject,
    p_limit: 120,
    p_window: "00:01:00",
  });
  if (rlErr) {
    console.error("[v1-receipts] rate limit check failed:", rlErr.message);
    return json({ error: "service_unavailable", message: "Service temporarily unavailable. Please retry." }, 503);
  }
  if (rlAllowed === false) {
    return json({ error: "rate_limited", message: "Too many API requests. Please retry shortly." }, 429);
  }

  const url = new URL(req.url);
  const parts = extractSubpath(url);

  // =========================================================================
  // GET: Shop info (/shop), single receipt, or paginated list
  // =========================================================================
  if (req.method === "GET") {
    if (parts[0] === "shop") {
      return json({
        shop_id: auth.shop.id,
        shop_name: auth.shop.shop_name,
        currency: auth.shop.currency || "EUR",
        country: auth.shop.country ?? null,
        default_vat_rate: auth.shop.default_vat_rate ?? null,
        scopes: auth.scopes,
      });
    }

    if (!auth.scopes.includes("receipts:read")) {
      return json({ error: "forbidden_scope" }, 403);
    }

    const idParam = (parts[0] && UUID_REGEX.test(parts[0]) ? parts[0] : (url.searchParams.get("id") || "")).trim();
    const extOrderParam = (url.searchParams.get("external_order_id") || "").trim();
    const receiptNumParam = (url.searchParams.get("receipt_number") || "").trim();

    const selectCols =
      "id, receipt_number, external_order_id, status, lifecycle_status, customer_email, customer_phone, net_total, vat_amount, gross_total, refunded_amount, currency, purchase_date, payment_method, short_code, claim_token, claim_expires_at, created_at, receipt_items(id, item_name, item_kind, serial_number, qty, refunded_qty, unit_price, vat_rate, discount_rate, warranty_months, warranty_days, net_total, vat_amount, gross_total, category, sort_order)";

    if (idParam || extOrderParam || receiptNumParam) {
      let query = serviceClient
        .from("business_receipts")
        .select(selectCols)
        .eq("shop_id", auth.shopId);

      if (idParam) {
        if (!UUID_REGEX.test(idParam)) return json({ error: "invalid_receipt_id" }, 400);
        query = query.eq("id", idParam);
      } else if (extOrderParam) {
        query = query.eq("external_order_id", extOrderParam).order("created_at", { ascending: false }).limit(1);
      } else if (receiptNumParam) {
        const num = Number(receiptNumParam);
        if (!Number.isInteger(num) || num <= 0) return json({ error: "invalid_receipt_number" }, 400);
        query = query.eq("receipt_number", num);
      }

      const { data: row, error } = await query.maybeSingle();
      if (error) {
        console.error("[v1-receipts] GET error:", error.message);
        return json({ error: "db_error" }, 500);
      }
      if (!row) return json({ error: "not_found" }, 404);
      return json(formatReceiptResponse(row as Record<string, unknown>), 200);
    }

    const limitRaw = Number(url.searchParams.get("limit") || "20");
    const limit = Number.isFinite(limitRaw) ? Math.min(100, Math.max(1, Math.trunc(limitRaw))) : 20;
    const beforeCursor = (url.searchParams.get("before") || url.searchParams.get("cursor") || "").trim();
    if (beforeCursor && Number.isNaN(Date.parse(beforeCursor))) {
      return json({ error: "invalid_cursor", message: "Cursor must be an ISO-8601 timestamp." }, 400);
    }

    let listQuery = serviceClient
      .from("business_receipts")
      .select(
        "id, receipt_number, external_order_id, status, lifecycle_status, customer_email, customer_phone, net_total, vat_amount, gross_total, refunded_amount, currency, purchase_date, payment_method, short_code, claim_token, claim_expires_at, created_at",
      )
      .eq("shop_id", auth.shopId)
      .order("created_at", { ascending: false })
      .limit(limit + 1);

    if (beforeCursor) {
      listQuery = listQuery.lt("created_at", beforeCursor);
    }

    const { data: rows, error } = await listQuery;

    if (error) {
      console.error("[v1-receipts] list error:", error.message);
      return json({ error: "db_error" }, 500);
    }
    const allRows = rows || [];
    const hasMore = allRows.length > limit;
    const pageRows = hasMore ? allRows.slice(0, limit) : allRows;
    const nextCursor = hasMore && pageRows.length > 0
      ? String((pageRows[pageRows.length - 1] as Record<string, unknown>).created_at || "")
      : null;

    return json({
      receipts: pageRows.map((r) => formatReceiptResponse(r as Record<string, unknown>)),
      next_cursor: nextCursor,
      has_more: hasMore,
    }, 200);
  }

  // =========================================================================
  // POST: Void / Refund OR Issue a new signed receipt
  // =========================================================================
  if (!auth.scopes.includes("receipts:write")) {
    return json({ error: "forbidden_scope" }, 403);
  }

  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return json({ error: "invalid_json" }, 400);
  }

  // Check if this is a lifecycle action: POST /:id/void, POST /:id/refund, POST /void, POST /refund, or body.action
  const pathAction = parts.length === 2 && (parts[1] === "void" || parts[1] === "refund")
    ? parts[1]
    : (parts.length === 1 && (parts[0] === "void" || parts[0] === "refund") ? parts[0] : null);
  const bodyAction = (body.action === "void" || body.action === "refund") ? body.action : null;
  const lifecycleAction = pathAction || bodyAction;

  if (lifecycleAction) {
    let targetReceiptId = (parts.length === 2 && UUID_REGEX.test(parts[0]) ? parts[0] : "")
      || (typeof body.receipt_id === "string" ? body.receipt_id.trim() : "");
    const extOrderId = typeof body.external_order_id === "string" ? body.external_order_id.trim() : "";

    if (!targetReceiptId && extOrderId) {
      const { data: found } = await serviceClient
        .from("business_receipts")
        .select("id")
        .eq("shop_id", auth.shopId)
        .eq("external_order_id", extOrderId)
        .order("created_at", { ascending: false })
        .limit(1)
        .maybeSingle();
      if (found?.id) targetReceiptId = String(found.id);
    }

    if (!targetReceiptId || !UUID_REGEX.test(targetReceiptId)) {
      return json({ error: "receipt_not_found" }, 404);
    }

    const reason = (typeof body.reason === "string" && body.reason.trim())
      ? body.reason.trim().slice(0, 300)
      : (lifecycleAction === "void" ? "Voided via API" : "Refunded via API");

    // Existing clients without an event ID retain the original lifecycle RPC.
    const eventId = lifecycleAction === "refund" ? body.refund_event_id : undefined;
    if (eventId !== undefined && (typeof eventId !== "string" || !IDEMPOTENCY_KEY_REGEX.test(eventId))) {
      return json({ error: "invalid_refund_event_id" }, 400);
    }
    const args = {
      p_shop_id: auth.shopId,
      p_actor_id: auth.shop.owner_id,
      p_receipt_id: targetReceiptId,
      p_reason: reason,
      p_items: Array.isArray(body.items) ? body.items : null,
    };
    const { data: lcRes, error: lcErr } = eventId
      ? await serviceClient.rpc("api_refund_once", { ...args, p_event_id: eventId })
      : await serviceClient.rpc("api_change_receipt_lifecycle", { ...args, p_action: lifecycleAction });

    if (lcErr) {
      const rawMsg = String(lcErr.message || "");
      const ALLOWED_LIFECYCLE_CODES = [
        "INVALID_ACTION",
        "INVALID_REASON",
        "RECEIPT_NOT_FOUND_OR_FORBIDDEN",
        "RECEIPT_ALREADY_CLOSED",
        "VOID_NOT_ALLOWED_AFTER_PARTIAL_REFUND",
        "VOID_WINDOW_EXPIRED",
        "INVALID_ITEMS",
        "INVALID_REFUND_QTY",
        "RECEIPT_ITEM_NOT_FOUND",
      ];
      const matched = ALLOWED_LIFECYCLE_CODES.find((code) => rawMsg.includes(code));
      if (!matched) {
        console.error("[v1-receipts] unexpected lifecycle error:", lcErr);
        return json({ error: "lifecycle_error" }, 500);
      }
      const status = matched === "RECEIPT_NOT_FOUND_OR_FORBIDDEN" || matched === "RECEIPT_ITEM_NOT_FOUND" ? 404 : 400;
      return json({ error: matched.toLowerCase() }, status);
    }

    return json({ ok: true, ...(lcRes as Record<string, unknown>) }, 200);
  }

  // =========================================================================
  // Issue a new signed receipt (Ed25519 v2)
  // =========================================================================
  const rawIdempotencyKey = (
    req.headers.get("idempotency-key") ||
    (typeof body.idempotency_key === "string" ? body.idempotency_key : "")
  ).trim();
  const idempotencyKey = rawIdempotencyKey || null;
  const externalOrderId = typeof body.external_order_id === "string"
    ? body.external_order_id.trim().slice(0, 128) || null
    : null;

  const customerEmail = typeof body.customer_email === "string"
    ? body.customer_email.trim().toLowerCase()
    : "";
  const customerPhone = typeof body.customer_phone === "string"
    ? body.customer_phone.trim()
    : "";
  const purchaseDate = (typeof body.purchase_date === "string" && body.purchase_date.trim())
    ? body.purchase_date.trim()
    : new Date().toISOString();
  const paymentMethod = (typeof body.payment_method === "string" && body.payment_method.trim())
    ? body.payment_method.trim().toLowerCase()
    : "online";
  const items = Array.isArray(body.items) ? body.items : [];

  const hasEmail = customerEmail.length > 0;
  const hasPhone = customerPhone.length > 0;
  const isWalkIn = !hasEmail && !hasPhone;

  if (idempotencyKey && !IDEMPOTENCY_KEY_REGEX.test(idempotencyKey)) {
    return json({ error: "invalid_idempotency_key", message: "Idempotency-Key must be 8-128 chars [A-Za-z0-9_.:-]." }, 400);
  }
  if (!isValidPurchaseDate(purchaseDate)) {
    return json({ error: "invalid_purchase_date" }, 400);
  }
  if (!ALLOWED_PAYMENT_METHODS.has(paymentMethod)) {
    return json({ error: "invalid_payment_method", allowed: Array.from(ALLOWED_PAYMENT_METHODS) }, 400);
  }
  if (hasEmail && (customerEmail.length > 254 || !EMAIL_REGEX.test(customerEmail))) {
    return json({ error: "invalid_customer_email" }, 400);
  }
  if (hasPhone && !E164_REGEX.test(customerPhone)) {
    return json({ error: "invalid_customer_phone", message: "Phone must be in E.164 format (e.g. +37255512345)." }, 400);
  }
  if (items.length === 0) {
    return json({ error: "no_items" }, 400);
  }
  if (items.length > MAX_ITEMS) {
    return json({ error: "too_many_items" }, 400);
  }

  let requestedCurrency: string | null = null;
  if (body.currency !== undefined && body.currency !== null) {
    const parsedCurrency = parseCurrencyCode(body.currency);
    if (!parsedCurrency.ok) {
      return json({
        error: "invalid_currency",
        message: "Currency must be a valid 3-letter ISO 4217 code (e.g. EUR, GBP, USD).",
      }, 400);
    }
    requestedCurrency = parsedCurrency.value;
  }

  const shopDefaultVat = Number(auth.shop.default_vat_rate ?? 0);
  for (const rawIt of items) {
    const it = rawIt as Record<string, unknown>;
    const itemName = typeof it?.item_name === "string" ? it.item_name.trim() : "";
    const category = typeof it?.category === "string" ? it.category.trim() : "";
    const qty = Number(it?.qty ?? 1);
    const unitPrice = Number(it?.unit_price);
    const hasEnteredPrice = it?.price_incl_vat === true && it?.entered_price !== undefined && it?.entered_price !== null;
    const enteredPrice = hasEnteredPrice ? Number(it.entered_price) : unitPrice;
    const warranty = Number(it?.warranty_months ?? 0);
    const warrantyDays = Number(it?.warranty_days ?? 0);
    if (
      !itemName ||
      itemName.length > MAX_ITEM_NAME_LEN ||
      category.length > MAX_CATEGORY_LEN ||
      !Number.isFinite(qty) || qty <= 0 || qty > MAX_QTY ||
      !Number.isFinite(unitPrice) || unitPrice < 0 || unitPrice > MAX_UNIT_PRICE ||
      (hasEnteredPrice && (!Number.isFinite(enteredPrice) || enteredPrice < 0 || enteredPrice > MAX_UNIT_PRICE)) ||
      !Number.isFinite(warranty) || !Number.isInteger(warranty) || warranty < 0 || warranty > MAX_WARRANTY_MONTHS ||
      !Number.isFinite(warrantyDays) || !Number.isInteger(warrantyDays) || warrantyDays < 0 || warrantyDays > 3650
    ) {
      return json({ error: "validation_failed", message: "Invalid item fields." }, 400);
    }
  }

  // Fast-path idempotency replay
  if (idempotencyKey) {
    const { data: existing } = await serviceClient
      .from("business_receipts")
      .select(
        "id, receipt_number, external_order_id, status, lifecycle_status, customer_email, customer_phone, net_total, vat_amount, gross_total, refunded_amount, currency, purchase_date, payment_method, short_code, claim_token, claim_expires_at",
      )
      .eq("shop_id", auth.shopId)
      .eq("idempotency_key", idempotencyKey)
      .maybeSingle();

    if (existing?.id) {
      if (requestedCurrency && normalizeShopCurrency(existing.currency) !== requestedCurrency) {
        return json({
          error: "currency_mismatch",
          expected_currency: normalizeShopCurrency(existing.currency),
          received_currency: requestedCurrency,
          receipt_exists: true,
        }, 422);
      }
      return json(formatReceiptResponse(existing as Record<string, unknown>, { idempotent_replay: true }), 200);
    }
  }

  const shopCurrency = normalizeShopCurrency(auth.shop.currency);
  if (requestedCurrency && requestedCurrency !== shopCurrency) {
    return json({
      error: "currency_mismatch",
      expected_currency: shopCurrency,
      received_currency: requestedCurrency,
      receipt_exists: false,
    }, 422);
  }

  const rawLocationId = typeof body.location_id === "string" ? body.location_id.trim() : "";
  if (rawLocationId && !UUID_REGEX.test(rawLocationId)) {
    return json({ error: "invalid_location_id" }, 400);
  }
  const locationId: string | null = rawLocationId || null;

  let posSerial: string | null = null;
  let validatedPosTerminalId: string | null = null;
  const rawPosTerminalId = typeof body.pos_terminal_id === "string" ? body.pos_terminal_id.trim() : "";
  if (rawPosTerminalId) {
    const { data: term } = await serviceClient
      .from("pos_terminals")
      .select("id, serial_number, is_active, location_id")
      .eq("id", rawPosTerminalId)
      .eq("shop_id", auth.shopId)
      .maybeSingle();
    if (!term?.is_active) {
      return json({ error: "invalid_pos_terminal" }, 400);
    }
    if (term.location_id && locationId && String(term.location_id) !== locationId) {
      return json({ error: "invalid_pos_terminal" }, 400);
    }
    validatedPosTerminalId = String(term.id);
    posSerial = String(term.serial_number);
  }


  const computedItems = items.map((rawIt, index) => {
    const it = rawIt as Record<string, unknown>;
    const qty = Number(it.qty ?? 1);
    let vatRate = it.vat_rate !== undefined && it.vat_rate !== null ? Number(it.vat_rate) : shopDefaultVat;
    if (!Number.isFinite(vatRate) || vatRate < 0) vatRate = 0;
    if (vatRate > 100) vatRate = 100;
    const warrantyDays = Math.max(0, Math.trunc(Number(it.warranty_days ?? 0) || 0));
    const warrantyMonths = warrantyDays > 0 ? 0 : Math.max(0, Math.trunc(Number(it.warranty_months ?? 0) || 0));
    let discount = Number(it.discount ?? 0);
    if (!Number.isFinite(discount) || discount < 0) discount = 0;
    if (discount > 100) discount = 100;

    const priceInclVat = it.price_incl_vat === true;
    let unitPrice = Number(it.unit_price);
    const rawEnteredPrice = it.entered_price !== undefined ? Number(it.entered_price) : unitPrice;
    let netTotal: number;
    let vatAmount: number;
    let grossTotal: number;

    if (priceInclVat && vatRate > 0 && Number.isFinite(rawEnteredPrice) && rawEnteredPrice > 0) {
      unitPrice = Math.round((rawEnteredPrice / (1 + vatRate / 100)) * 10000) / 10000;
      const baseGross = round2(qty * rawEnteredPrice);
      const grossDiscount = round2(baseGross * (discount / 100));
      grossTotal = round2(baseGross - grossDiscount);
      netTotal = round2(grossTotal / (1 + vatRate / 100));
      vatAmount = round2(grossTotal - netTotal);
    } else {
      const baseTotal = round2(qty * unitPrice);
      const discountAmount = round2(baseTotal * (discount / 100));
      netTotal = round2(baseTotal - discountAmount);
      vatAmount = round2(netTotal * (vatRate / 100));
      grossTotal = round2(netTotal + vatAmount);
    }

    const serialRaw = typeof it.serial_number === "string" ? it.serial_number.trim().slice(0, 80) : "";
    return {
      item_name: String(it.item_name).trim(),
      item_kind: it.item_kind === "service" ? "service" : "product",
      serial_number: serialRaw || null,
      qty,
      unit_price: unitPrice,
      vat_rate: vatRate,
      warranty_months: warrantyMonths,
      warranty_days: warrantyDays,
      discount_rate: discount,
      category: typeof it.category === "string" && it.category.trim() ? it.category.trim() : null,
      net_total: netTotal,
      vat_amount: vatAmount,
      gross_total: grossTotal,
      sort_order: index,
    };
  });

  const netTotal = round2(computedItems.reduce((s, it) => s + it.net_total, 0));
  const vatAmount = round2(computedItems.reduce((s, it) => s + it.vat_amount, 0));
  const grossTotal = round2(netTotal + vatAmount);

  let matchedProfile: { id: string; email: string | null; phone: string | null } | null = null;
  if (!isWalkIn) {
    const res = await serviceClient.rpc("find_profile_by_contact", {
      p_email: hasEmail ? customerEmail : null,
      p_phone: hasPhone ? customerPhone : null,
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
  const customerUserId: string | null = isWalkIn ? null : (matchedProfile?.id || null);
  const resolvedEmail: string | null = isWalkIn
    ? null
    : ((matchedProfile?.email || (hasEmail ? customerEmail : "")).trim().toLowerCase() || null);
  const resolvedPhone: string | null = isWalkIn
    ? null
    : ((matchedProfile?.phone || (hasPhone ? customerPhone : "")).trim() || null);

  if (!auth.shop.private_key) {
    return json({ error: "shop_key_missing" }, 500);
  }

  const { data: allocatedNumber, error: allocError } = await serviceClient.rpc("allocate_receipt_number");
  const receiptNumber = Number(allocatedNumber);
  if (allocError || !Number.isFinite(receiptNumber) || receiptNumber <= 0) {
    console.error("[v1-receipts] allocate_receipt_number failed:", allocError);
    return json({ error: "db_error" }, 500);
  }

  const snapshotWarrantyTerms = normalizeWarrantyTerms(auth.shop.warranty_terms);

  // Stage 8: Resolve unified seller_snapshot & strict branch contacts (never leaks hidden/legal contacts)
  let resolvedProfile: Record<string, unknown> | null = null;
  let sellerSnapshot: Record<string, unknown> | null = null;
  {
    const { data: profData, error: profErr } = await serviceClient.rpc("resolve_shop_receipt_profile", {
      p_shop_id: auth.shopId,
      p_location_id: locationId ?? null,
    });
    if (profErr || !profData || typeof profData !== "object") {
      console.error("[v1-receipts] resolve_shop_receipt_profile failed:", profErr);
      return json({ error: "db_error" }, 500);
    }
    resolvedProfile = profData as Record<string, unknown>;
    if (resolvedProfile.seller_snapshot && typeof resolvedProfile.seller_snapshot === "object") {
      sellerSnapshot = resolvedProfile.seller_snapshot as Record<string, unknown>;
    }
  }

  const configuredSigVersion = Number(Deno.env.get("RECEIPT_SIG_VERSION") || "4");
  const sigVersion = configuredSigVersion === 3 ? 3 : 4;
  if (sigVersion === 4 && !sellerSnapshot) {
    console.error("[v1-receipts] seller_snapshot missing for v4 receipt");
    return json({ error: "db_error" }, 500);
  }

  const resolvedLocationId = (resolvedProfile?.location_id as string | null) ?? locationId ?? null;
  const resolvedLocationName = (resolvedProfile?.location_name as string | null) ?? null;
  const resolvedLocationAddress = (typeof resolvedProfile?.address === "string" && resolvedProfile.address.trim())
    ? resolvedProfile.address.trim()
    : (auth.shop.address ?? null);
  const resolvedLocationPhone = (typeof resolvedProfile?.public_phone === "string" && resolvedProfile.public_phone.trim())
    ? resolvedProfile.public_phone.trim()
    : null;
  const resolvedLocationEmail = (typeof resolvedProfile?.public_email === "string" && resolvedProfile.public_email.trim())
    ? resolvedProfile.public_email.trim()
    : null;
  const resolvedReplyTo = resolvedLocationEmail;

  let fiscalSignature: string;
  try {
    const privateKey = await importPrivateKey(auth.shop.private_key);
    const sigItems = computedItems.map((it) => ({
      itemName: it.item_name,
      itemKind: it.item_kind,
      serialNumber: it.serial_number,
      qty: it.qty,
      unitPrice: it.unit_price,
      discountRate: it.discount_rate,
      vatRate: it.vat_rate,
      warrantyMonths: it.warranty_months,
      warrantyDays: it.warranty_days,
      netTotal: it.net_total,
      vatAmount: it.vat_amount,
    }));
    let signData: string;
    if (sigVersion === 4 && sellerSnapshot) {
      const sellerSnapshotHash = await hashSellerSnapshot(sellerSnapshot);
      signData = buildSignaturePayloadV4({
        taxId: null,
        sellerSnapshotHash,
        receiptNumber,
        currency: shopCurrency,
        posSerial,
        paymentMethod,
        purchaseDate,
        items: sigItems,
        netTotal,
        vatAmount,
        grossTotal,
        warrantyTerms: snapshotWarrantyTerms,
      });
    } else {
      signData = buildSignaturePayloadV3({
        taxId: auth.shop.tax_id,
        receiptNumber,
        currency: shopCurrency,
        posSerial,
        paymentMethod,
        purchaseDate,
        items: sigItems,
        netTotal,
        vatAmount,
        grossTotal,
        warrantyTerms: snapshotWarrantyTerms,
      });
    }
    fiscalSignature = await signPayload(signData, privateKey);
  } catch (err) {
    console.error("[v1-receipts] signing failed:", err);
    return json({ error: "signing_failed" }, 500);
  }

  let shortCode: string | null = generateShortCode(10);
  // Generate claim_token for unclaimed receipts (walk-in or pending) so merchant can embed a 1-click claim link in order emails
  const claimToken: string | null = status === "pending" ? generateClaimToken(24) : null;

  const issueParams = {
    p_shop_id: auth.shopId,
    p_customer_email: resolvedEmail,
    p_net_total: netTotal,
    p_vat_amount: vatAmount,
    p_gross_total: grossTotal,
    p_purchase_date: purchaseDate,
    p_payment_method: paymentMethod,
    p_status: status,
    p_fiscal_hash: fiscalSignature,
    p_shop_name: auth.shop.shop_name,
    p_tax_id: sigVersion === 4 ? null : (auth.shop.tax_id ?? null),
    p_address: resolvedLocationAddress,
    p_logo_path: auth.shop.logo_path,
    p_country: (resolvedProfile?.country as string | null) ?? auth.shop.country,
    p_currency: shopCurrency,
    p_pos_terminal_id: validatedPosTerminalId,
    p_pos_serial: posSerial,
    p_items: computedItems,
    p_receipt_number: receiptNumber,
    p_sig_version: sigVersion,
    p_idempotency_key: idempotencyKey,
    p_customer_phone: resolvedPhone,
    p_customer_user_id: customerUserId,
    p_short_code: shortCode,
    p_claim_token: claimToken,
    p_external_order_id: externalOrderId || null,
    p_warranty_terms: snapshotWarrantyTerms,
    p_location_id: resolvedLocationId,
    p_location_name: resolvedLocationName,
    p_location_phone: resolvedLocationPhone,
    p_location_email: resolvedLocationEmail,
    p_issued_by_user_id: null,
    p_issued_by_name: "API",
    p_issued_by_role: "api",
    p_seller_snapshot: sigVersion === 4 ? sellerSnapshot : null,
  };

  let { data: result, error: rpcError } = await serviceClient.rpc("issue_business_receipt", issueParams);

  if (rpcError && String(rpcError.code || "") === "23505" && String(rpcError.message || "").includes("short_code")) {
    shortCode = generateShortCode(10);
    issueParams.p_short_code = shortCode;
    ({ data: result, error: rpcError } = await serviceClient.rpc("issue_business_receipt", issueParams));
  }

  // Race-condition idempotency fallback
  if (rpcError && String(rpcError.code || "") === "23505" && idempotencyKey) {
    const { data: existing } = await serviceClient
      .from("business_receipts")
      .select(
        "id, receipt_number, external_order_id, status, lifecycle_status, customer_email, customer_phone, net_total, vat_amount, gross_total, refunded_amount, currency, purchase_date, payment_method, short_code, claim_token, claim_expires_at",
      )
      .eq("shop_id", auth.shopId)
      .eq("idempotency_key", idempotencyKey)
      .maybeSingle();
    if (existing?.id) {
      if (requestedCurrency && normalizeShopCurrency(existing.currency) !== requestedCurrency) {
        return json({
          error: "currency_mismatch",
          expected_currency: normalizeShopCurrency(existing.currency),
          received_currency: requestedCurrency,
          receipt_exists: true,
        }, 422);
      }
      return json(formatReceiptResponse(existing as Record<string, unknown>, { idempotent_replay: true }), 200);
    }
  }

  if (rpcError || !result?.id) {
    const rpcErrMsg = String(rpcError?.message || "");
    if (isCurrencyMismatchRpcError(rpcError)) {
      const freshCurrency = await fetchFreshShopCurrency(serviceClient, auth.shopId, shopCurrency);
      return json({
        error: "currency_mismatch",
        expected_currency: freshCurrency,
        received_currency: requestedCurrency ?? shopCurrency,
        receipt_exists: false,
      }, 422);
    }
    if (rpcErrMsg.includes("LOCATION_ARCHIVED_OR_INVALID")) {
      return json({ error: "invalid_location_id" }, 400);
    }
    if (rpcErrMsg.includes("INVALID_POS_TERMINAL_LOCATION")) {
      return json({ error: "invalid_pos_terminal" }, 400);
    }
    console.error("[v1-receipts] issue_business_receipt failed:", rpcError);
    return json({ error: "db_error" }, 500);
  }

  shortCode = (result.short_code as string | null) ?? shortCode;
  const claimExpiresAt = (result.claim_expires_at as string | null) ?? null;

  const emailResult = resolvedEmail
    ? await sendReceiptEmailWithQuota(serviceClient, {
        shopId: auth.shopId,
        shopName: auth.shop.shop_name,
        shopCountry: auth.shop.country,
        shopLogoPath: auth.shop.logo_path,
        dailyEmailLimit: auth.shop.daily_email_limit,
        warrantyTerms: snapshotWarrantyTerms,
        replyTo: resolvedReplyTo,
        lang: typeof body.lang === "string" ? body.lang : null,
        toEmail: resolvedEmail,
        receiptNumber: Number(result.receipt_number ?? receiptNumber),
        currency: shopCurrency,
        grossTotal,
        purchaseDate,
        shortCode,
        claimToken,
        items: computedItems,
      })
    : { sent: false, provider: null, reason: "no_email" };

  return json(
    formatReceiptResponse(
      {
        id: result.id,
        receipt_number: result.receipt_number,
        external_order_id: externalOrderId,
        status,
        lifecycle_status: "active",
        customer_email: resolvedEmail,
        customer_phone: resolvedPhone,
        net_total: netTotal,
        vat_amount: vatAmount,
        gross_total: grossTotal,
        refunded_amount: 0,
        currency: shopCurrency,
        purchase_date: purchaseDate,
        payment_method: paymentMethod,
        short_code: shortCode,
        claim_token: claimToken,
        claim_expires_at: claimExpiresAt,
      },
      {
        idempotent_replay: false,
        email_sent: emailResult.sent,
        email_quota: emailResult.quota ?? null,
      },
    ),
    201,
  );
});
