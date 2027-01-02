// supabase/functions/issue-receipt/index.ts
//
// Серверная выписка и подпись чека Valuon (Ed25519, sig_version = 2)
// Деплой: supabase functions deploy issue-receipt

import { createClient } from "https://esm.sh/@supabase/supabase-js@2.49.1";
import { buildCorsHeaders } from "../_shared/cors.ts";
import { buildSignaturePayloadV3, buildSignaturePayloadV4, hashSellerSnapshot, normalizeWarrantyTerms } from "../_shared/receipt-signature.ts";
import { sendReceiptEmailWithQuota } from "../_shared/receipt-email.ts";
import { digest, passAction, uuid } from "../_shared/buyer-pass.ts";
import { round2 } from "../_shared/receipt-money.ts";
import {
  fetchFreshShopCurrency,
  isCurrencyMismatchRpcError,
  normalizeShopCurrency,
  parseCurrencyCode,
} from "../_shared/currency.ts";
import {
  AUTHORITATIVE_RECEIPT_ITEM_SELECT,
  EXISTING_RECEIPT_SELECT,
  buildBuyerPassIssueResponse,
  buildFreshIssueResponse,
  buildReplayIssueResponse,
} from "../_shared/issue-receipt-response.ts";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const ANON_KEY = Deno.env.get("SUPABASE_ANON_KEY")!;
const SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;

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
  const encoder = new TextEncoder();
  const signature = await crypto.subtle.sign("Ed25519", privateKey, encoder.encode(data));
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

interface ItemInput {
  item_name: string;
  item_kind?: string | null;
  sku?: string | null;
  serial_number?: string | null;
  qty: number;
  unit_price: number;
  price_incl_vat?: boolean;
  entered_price?: number;
  vat_rate: number;
  warranty_months: number;
  warranty_days?: number;
  discount: number;
  category: string | null;
}

interface IssuePayload {
  pass_action?: string;
  draft?: string;
  pass_binding_id?: string;
  shop_id: string;
  location_id?: string | null;
  idempotency_key?: string | null;
  customer_email?: string | null;
  customer_phone?: string | null;
  walk_in?: boolean;
  lang?: string | null;
  purchase_date: string;
  payment_method: string;
  pos_terminal_id: string | null;
  expected_currency?: unknown;
  currency?: unknown;
  items: ItemInput[];
}

interface MatchedProfile {
  id: string;
  email: string | null;
  phone: string | null;
}

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const E164_REGEX = /^\+[1-9]\d{6,14}$/;
const IDEMPOTENCY_KEY_REGEX = /^[A-Za-z0-9_-]{16,128}$/;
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
  if (year < 2000 || month < 1 || month > 12 || day < 1 || day > 31) {
    return false;
  }
  const dt = new Date(Date.UTC(year, month - 1, day));
  if (
    dt.getUTCFullYear() !== year ||
    dt.getUTCMonth() !== month - 1 ||
    dt.getUTCDate() !== day
  ) {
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

function json(body: unknown, status: number, corsHeaders: Record<string, string>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...corsHeaders,
      "Content-Type": "application/json",
      "Cache-Control": "no-store",
    },
  });
}

type SavedItemsResult =
  | { ok: true; items: Record<string, unknown>[] }
  | { ok: false; error: unknown };

type SavedReceiptLookupResult =
  | { ok: true; receipt: Record<string, unknown> | null }
  | { ok: false; error: unknown };

async function fetchSavedReceiptItems(
  serviceClient: ReturnType<typeof createClient>,
  receiptId: string,
): Promise<SavedItemsResult> {
  try {
    const { data, error } = await serviceClient
      .from("receipt_items")
      .select(AUTHORITATIVE_RECEIPT_ITEM_SELECT)
      .eq("receipt_id", receiptId)
      .order("sort_order", { ascending: true });
    if (error) {
      console.error("[issue-receipt] saved receipt_items lookup failed:", error);
      return { ok: false, error };
    }
    if (!Array.isArray(data)) {
      return { ok: false, error: "invalid_receipt_items_response" };
    }
    return { ok: true, items: data as Record<string, unknown>[] };
  } catch (error) {
    console.error("[issue-receipt] saved receipt_items lookup threw:", error);
    return { ok: false, error };
  }
}

async function hydrateSavedReceiptRow(
  serviceClient: ReturnType<typeof createClient>,
  row: Record<string, unknown>,
): Promise<SavedReceiptLookupResult> {
  if (!Array.isArray(row.receipt_items)) {
    if (!row.id) return { ok: false, error: "missing_receipt_id" };
    const itemsRes = await fetchSavedReceiptItems(serviceClient, String(row.id));
    if (!itemsRes.ok) return { ok: false, error: itemsRes.error };
    row.receipt_items = itemsRes.items;
  }
  return { ok: true, receipt: row };
}

async function findExistingIdempotentReceipt(
  serviceClient: ReturnType<typeof createClient>,
  shopId: string,
  idempotencyKey: string,
): Promise<SavedReceiptLookupResult> {
  try {
    const { data, error } = await serviceClient
      .from("business_receipts")
      .select(EXISTING_RECEIPT_SELECT)
      .eq("shop_id", shopId)
      .eq("idempotency_key", idempotencyKey)
      .maybeSingle();

    if (error) {
      if (String(error.code || "") === "42703") {
        return { ok: true, receipt: null };
      }
      console.error("[issue-receipt] idempotency lookup failed:", error);
      return { ok: false, error };
    }
    if (!data) return { ok: true, receipt: null };
    return await hydrateSavedReceiptRow(serviceClient, data as Record<string, unknown>);
  } catch (error) {
    console.error("[issue-receipt] idempotency lookup threw:", error);
    return { ok: false, error };
  }
}

async function findExistingReceiptById(
  serviceClient: ReturnType<typeof createClient>,
  receiptId: string,
): Promise<SavedReceiptLookupResult> {
  try {
    const { data, error } = await serviceClient
      .from("business_receipts")
      .select(EXISTING_RECEIPT_SELECT)
      .eq("id", receiptId)
      .maybeSingle();

    if (error) {
      console.error("[issue-receipt] receipt lookup by id failed:", error);
      return { ok: false, error };
    }
    if (!data) return { ok: true, receipt: null };
    return await hydrateSavedReceiptRow(serviceClient, data as Record<string, unknown>);
  } catch (error) {
    console.error("[issue-receipt] receipt lookup by id threw:", error);
    return { ok: false, error };
  }
}

Deno.serve(async (req: Request) => {
  const corsHeaders = {
    ...buildCorsHeaders(req, { extraHeaders: ["idempotency-key"] }),
    "Cache-Control": "no-store",
    "Access-Control-Allow-Methods": "POST, PUT, OPTIONS",
  };

  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });
  const cancelPendingIssue = req.method === "PUT";
  if (req.method !== "POST" && !cancelPendingIssue) return json({ error: "method_not_allowed" }, 405, corsHeaders);

  const authHeader = req.headers.get("Authorization") || "";
  if (!authHeader.startsWith("Bearer ")) {
    return json({ error: "unauthorized" }, 401, corsHeaders);
  }
  const jwt = authHeader.slice(7).trim();
  if (!jwt) {
    return json({ error: "unauthorized" }, 401, corsHeaders);
  }

  const userClient = createClient(SUPABASE_URL, ANON_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { headers: { Authorization: authHeader } },
  });

  const { data: userData, error: userError } = await userClient.auth.getUser(jwt);
  if (userError || !userData?.user) {
    console.error("[issue-receipt] auth.getUser failed:", userError?.message);
    return json({ error: "unauthorized" }, 401, corsHeaders);
  }
  const callerUserId = userData.user.id;

  let body: Partial<IssuePayload>;
  try {
    body = await req.json();
  } catch {
    return json({ error: "bad_request" }, 400, corsHeaders);
  }

  const serviceClient = createClient(SUPABASE_URL, SERVICE_ROLE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  if (!body || typeof body !== "object") return json({error:"bad_request"},400,corsHeaders);
  const action = body.pass_action;
  if (action && action !== "resolve" && action !== "recover" && !cancelPendingIssue) {
    return passAction(serviceClient, callerUserId, action, {...body}, corsHeaders);
  }
  const recovering = action === "recover" && !cancelPendingIssue;
  const resolving = action === "resolve" && !cancelPendingIssue;
  const pass = !cancelPendingIssue && (resolving || "pass_binding_id" in body);
  const shopId = String(body.shop_id || "").trim();
  const rawIdempotencyKey = (
    req.headers.get("idempotency-key") ||
    (typeof body.idempotency_key === "string" ? body.idempotency_key : "")
  ).trim();
  const idempotencyKey = rawIdempotencyKey || null;
  const customerEmail = typeof body.customer_email === "string"
    ? body.customer_email.trim().toLowerCase()
    : "";
  const customerPhone = typeof body.customer_phone === "string"
    ? body.customer_phone.trim()
    : "";
  const purchaseDate = String(body.purchase_date || "").trim();
  const paymentMethod = String(body.payment_method || "").trim().toLowerCase();
  const items = Array.isArray(body.items) ? body.items : [];

  const hasEmail = customerEmail.length > 0;
  const hasPhone = customerPhone.length > 0;
  const isWalkIn = body.walk_in === true && !hasEmail && !hasPhone;

  if (pass && recovering) return json({error:"validation_failed"},400,corsHeaders);
  if (pass && (!uuid(body.draft) || (!resolving && (!uuid(body.pass_binding_id) || !idempotencyKey)) ||
      hasEmail || hasPhone || body.walk_in || "customer_user_id" in body || "claim_token" in body ||
      (resolving && (idempotencyKey || body.pass_binding_id)))) {
    return json({error:"validation_failed"},400,corsHeaders);
  }
  if (recovering && !idempotencyKey) return json({error:"invalid_idempotency_key"},400,corsHeaders);
  if (!shopId || (!recovering && !cancelPendingIssue && (!purchaseDate || !paymentMethod || (!hasEmail && !hasPhone && !isWalkIn && !pass)))) {
    return json({ error: "validation_failed" }, 400, corsHeaders);
  }
  if ((cancelPendingIssue && !idempotencyKey) || (idempotencyKey && !IDEMPOTENCY_KEY_REGEX.test(idempotencyKey))) {
    return json({ error: "invalid_idempotency_key" }, 400, corsHeaders);
  }
  if (!recovering && !cancelPendingIssue && !isValidPurchaseDate(purchaseDate)) {
    return json({ error: "invalid_purchase_date" }, 400, corsHeaders);
  }
  if (!recovering && !cancelPendingIssue && !ALLOWED_PAYMENT_METHODS.has(paymentMethod)) {
    return json({ error: "invalid_payment_method" }, 400, corsHeaders);
  }
  if (hasEmail && (customerEmail.length > 254 || !EMAIL_REGEX.test(customerEmail))) {
    return json({ error: "validation_failed" }, 400, corsHeaders);
  }
  if (hasPhone && !E164_REGEX.test(customerPhone)) {
    return json({ error: "validation_failed" }, 400, corsHeaders);
  }
  if (!recovering && !cancelPendingIssue && items.length === 0) {
    return json({ error: "no_items" }, 400, corsHeaders);
  }
  if (items.length > MAX_ITEMS) {
    return json({ error: "too_many_items" }, 400, corsHeaders);
  }
  for (const it of items) {
    const itemName = typeof it?.item_name === "string" ? it.item_name.trim() : "";
    const category = typeof it?.category === "string" ? it.category.trim() : "";
    const qty = Number(it?.qty);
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
      !Number.isFinite(warranty) || !Number.isInteger(warranty) ||
      warranty < 0 || warranty > MAX_WARRANTY_MONTHS ||
      !Number.isFinite(warrantyDays) || !Number.isInteger(warrantyDays) ||
      warrantyDays < 0 || warrantyDays > 3650
    ) {
      return json({ error: "validation_failed" }, 400, corsHeaders);
    }
  }

  const { data: shop, error: shopError } = await userClient
    .from("shops")
    .select("id, shop_name, tax_id, address, country, currency, logo_path, contact_email, contact_phone, daily_email_limit, warranty_terms, owner_id")
    .eq("id", shopId)
    .single();

  if (shopError || !shop) {
    return json({ error: "shop_not_found" }, 404, corsHeaders);
  }

  let clientExpectedCurrency: string | null = null;
  const rawClientCurrency = body.expected_currency !== undefined ? body.expected_currency : body.currency;
  if (!cancelPendingIssue && !recovering && rawClientCurrency !== undefined && rawClientCurrency !== null) {
    const parsedCurrency = parseCurrencyCode(rawClientCurrency);
    if (!parsedCurrency.ok) {
      return json({ error: "invalid_currency" }, 400, corsHeaders);
    }
    clientExpectedCurrency = parsedCurrency.value;
  }

  // Authorize caller: owner OR active staff member (manager / cashier)
  const { data: actorRows, error: actorErr } = await serviceClient.rpc("resolve_shop_actor_info", {
    p_shop_id: shopId,
    p_user_id: callerUserId,
  });
  const actorRow = Array.isArray(actorRows) ? actorRows[0] : actorRows;
  const actorRole: string | null = actorRow?.actor_role ?? (shop.owner_id === callerUserId ? "owner" : null);
  const actorName: string = String(actorRow?.actor_name || "Owner").trim().slice(0, 120);

  if (actorErr || !actorRole || !["owner", "manager", "cashier"].includes(actorRole)) {
    console.warn("[issue-receipt] forbidden shop access:", { shopId, callerUserId });
    return json({ error: "staff_access_revoked" }, 403, corsHeaders);
  }

  // Resolve target location (explicit location_id or caller's default/first active location)
  const requestedLocationId = typeof body.location_id === "string" && body.location_id.trim()
    ? body.location_id.trim()
    : null;

  let targetLocation: {
    id: string;
    name: string;
    address: string;
    contact_phone: string | null;
    contact_email: string | null;
    archived_at: string | null;
  } | null = null;

  if (requestedLocationId) {
    const { data: locRow } = await serviceClient
      .from("shop_locations")
      .select("id, name, address, contact_phone, contact_email, archived_at")
      .eq("id", requestedLocationId)
      .eq("shop_id", shopId)
      .maybeSingle();
    if (!locRow || locRow.archived_at) {
      return json({ error: "location_archived" }, 400, corsHeaders);
    }
    targetLocation = locRow;
  } else if (actorRole === "owner") {
    const { data: defLoc } = await serviceClient
      .from("shop_locations")
      .select("id, name, address, contact_phone, contact_email, archived_at")
      .eq("shop_id", shopId)
      .is("archived_at", null)
      .order("is_default", { ascending: false })
      .order("created_at", { ascending: true })
      .limit(1)
      .maybeSingle();
    targetLocation = defLoc ?? null;
  } else {
    const { data: allowedLocs } = await userClient
      .from("shop_locations")
      .select("id, name, address, contact_phone, contact_email, archived_at")
      .eq("shop_id", shopId)
      .is("archived_at", null)
      .order("is_default", { ascending: false })
      .order("created_at", { ascending: true })
      .limit(1);
    targetLocation = Array.isArray(allowedLocs) ? (allowedLocs[0] ?? null) : null;
  }

  if (!targetLocation) {
    return json({ error: "location_access_revoked" }, 403, corsHeaders);
  }

  const { data: canUseLoc } = await serviceClient.rpc("user_can_access_location", {
    p_shop_id: shopId,
    p_location_id: targetLocation.id,
    p_user_id: callerUserId,
    p_roles: ["owner", "manager", "cashier"],
  });
  if (canUseLoc !== true) {
    console.warn("[issue-receipt] forbidden location access:", { shopId, locationId: targetLocation.id, callerUserId });
    return json({ error: "location_access_revoked" }, 403, corsHeaders);
  }

  if (cancelPendingIssue) {
    const { data: cancelled, error } = await serviceClient.rpc("cancel_pending_receipt_issue", {
      p_shop_id: shopId,
      p_key: idempotencyKey,
    });
    if (error || typeof cancelled !== "boolean") {
      console.error("[issue-receipt] cancellation failed:", error);
      return json({ error: "receipt_issue_cancel_unconfirmed" }, 503, corsHeaders);
    }
    if (cancelled) return json({ issue_cancelled: true }, 200, corsHeaders);
  }

  // Fast-path idempotency replay before allocating a receipt number or signing.
  // Distinguish a genuine "not found" from a technical read error: never fall through to fresh issuance on read failure.
  const existingLookup: SavedReceiptLookupResult = idempotencyKey
    ? await findExistingIdempotentReceipt(serviceClient, shopId, idempotencyKey)
    : { ok: true, receipt: null };
  if (!existingLookup.ok) {
    return json(
      { error: cancelPendingIssue ? "receipt_issue_cancel_unconfirmed" : "issue_unknown" },
      503,
      corsHeaders,
    );
  }
  const existing = existingLookup.receipt;
  if (!pass && existing) {
    if (recovering && existing.delivery_channel !== "buyer_pass") {
      return json({error:"issue_conflict"},409,corsHeaders);
    }
    if (existing?.delivery_channel === "buyer_pass" && !cancelPendingIssue && !recovering) {
      return json({error:"issue_conflict"},409,corsHeaders);
    }
    if (existing?.id) {
      if (clientExpectedCurrency && normalizeShopCurrency(existing.currency) !== clientExpectedCurrency) {
        return json({
          error: "currency_mismatch",
          expected_currency: normalizeShopCurrency(existing.currency),
          received_currency: clientExpectedCurrency,
          receipt_exists: true,
        }, 409, corsHeaders);
      }
      return json(buildReplayIssueResponse(existing), 200, corsHeaders);
    }
  }

  if (cancelPendingIssue) {
    return json({ error: "receipt_issue_cancel_unconfirmed" }, 503, corsHeaders);
  }

  if (recovering) return json({error:"issue_unknown"},503,corsHeaders);
  let posSerial: string | null = null;
  let validatedPosTerminalId: string | null = null;
  const rawPosTerminalId = body.pos_terminal_id ? String(body.pos_terminal_id).trim() : null;
  if (rawPosTerminalId) {
    const { data: term, error: terminalError } = await userClient
      .from("pos_terminals")
      .select("id, serial_number, is_active, location_id")
      .eq("id", rawPosTerminalId)
      .eq("shop_id", shopId)
      .maybeSingle();
    if (terminalError) {
      console.error("[issue-receipt] terminal lookup failed:", terminalError);
      return json({ error: "terminal_lookup_failed" }, 503, corsHeaders);
    }
    if (!term?.is_active || (term.location_id && term.location_id !== targetLocation.id)) {
      return json({ error: "invalid_pos_terminal" }, 400, corsHeaders);
    }
    validatedPosTerminalId = term.id;
    posSerial = term.serial_number;
  }


  const computedItems = items.map((it, index) => {
    const qty = Number(it.qty);
    let vatRate = Number(it.vat_rate);
    if (!Number.isFinite(vatRate) || vatRate < 0) vatRate = 0;
    if (vatRate > 100) vatRate = 100;
    const warrantyDays = Math.max(0, Math.trunc(Number(it.warranty_days ?? 0) || 0));
    const warrantyMonths = warrantyDays > 0 ? 0 : Math.max(0, Math.trunc(Number(it.warranty_months ?? 0) || 0));
    let discount = Number(it.discount);
    if (!Number.isFinite(discount) || discount < 0) discount = 0;
    if (discount > 100) discount = 100;

    const priceInclVat = it.price_incl_vat === true;
    const rawEnteredPrice = Number(it.entered_price);
    let unitPrice = Number(it.unit_price);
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

    const skuRaw = typeof it.sku === "string" ? it.sku.trim().slice(0, 80) : "";
    const serialRaw = typeof it.serial_number === "string" ? it.serial_number.trim().slice(0, 80) : "";
    return {
      item_name: String(it.item_name).trim(),
      item_kind: it.item_kind === "service" ? "service" : "product",
      sku: skuRaw || null,
      serial_number: serialRaw || null,
      qty,
      unit_price: unitPrice,
      vat_rate: vatRate,
      warranty_months: warrantyMonths,
      warranty_days: warrantyDays,
      discount_rate: discount,
      category: it.category ? String(it.category).trim() : null,
      net_total: netTotal,
      vat_amount: vatAmount,
      gross_total: grossTotal,
      sort_order: index,
    };
  });

  const netTotal = round2(computedItems.reduce((s, it) => s + it.net_total, 0));
  const vatAmount = round2(computedItems.reduce((s, it) => s + it.vat_amount, 0));
  const grossTotal = round2(netTotal + vatAmount);
  const shopCurrency = normalizeShopCurrency(shop.currency);
  const snapshotWarrantyTerms = normalizeWarrantyTerms(shop.warranty_terms);

  if (pass && existing && clientExpectedCurrency && normalizeShopCurrency(existing.currency) !== clientExpectedCurrency) {
    return json({
      error: "currency_mismatch",
      expected_currency: normalizeShopCurrency(existing.currency),
      received_currency: clientExpectedCurrency,
      receipt_exists: true,
    }, 409, corsHeaders);
  }
  if (!existing && clientExpectedCurrency && clientExpectedCurrency !== shopCurrency) {
    return json({
      error: "currency_mismatch",
      expected_currency: shopCurrency,
      received_currency: clientExpectedCurrency,
      receipt_exists: false,
    }, 409, corsHeaders);
  }

  const passDigest = pass ? await digest(JSON.stringify([shopId, body.draft, purchaseDate, paymentMethod,
    validatedPosTerminalId, posSerial, shopCurrency, computedItems, grossTotal, snapshotWarrantyTerms])) : null;
  if (resolving) {
    return passAction(serviceClient,callerUserId,"resolve",{
      ...body, amount:grossTotal,currency:shopCurrency,digest:passDigest
    },corsHeaders);
  }
  if (pass && existing) {
    // Match the exact bound draft before reusing a signed receipt. No new number is needed.
    if (existing.delivery_channel !== "buyer_pass") return json({error:"issue_conflict"},409,corsHeaders);
    const replay = await serviceClient.rpc("issue_buyer_pass_receipt", {
      p_actor: callerUserId, p_binding: body.pass_binding_id, p_draft: body.draft, p_digest: passDigest,
      p: {p_shop_id:shopId, p_idempotency_key:idempotencyKey},
    });
    if (replay.data?.id) {
      let savedItems: Record<string, unknown>[];
      if (Array.isArray(existing.receipt_items)) {
        savedItems = existing.receipt_items as Record<string, unknown>[];
      } else {
        const itemsRes = await fetchSavedReceiptItems(serviceClient, String(replay.data.id));
        if (!itemsRes.ok) return json({ error: "issue_unknown" }, 503, corsHeaders);
        savedItems = itemsRes.items;
      }
      return json(buildBuyerPassIssueResponse(replay.data as Record<string, unknown>, {
        purchaseDate: existing.purchase_date,
        paymentMethod: existing.payment_method,
        shopName: existing.shop_name,
        address: existing.address,
        items: savedItems,
      }), 200, corsHeaders);
    }
    if (replay.error?.message === "issue_conflict") return json({error:"issue_conflict"},409,corsHeaders);
    return json({error:"issue_unknown"},503,corsHeaders);
  }
  if (pass && Deno.env.get("BUYER_PASS_DISABLED") === "true") return json({error:"pass_disabled"},403,corsHeaders);
  let matchedProfile: MatchedProfile | null = null;
  let lookupFallbackVerified = false;

  if (!isWalkIn && !pass) {
    for (let attempt = 1; attempt <= 3; attempt++) {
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
        break;
      }

      if (res.error.code === "42883" || res.error.code === "PGRST202") {
        if (hasPhone) {
          const { data: byPhone } = await serviceClient
            .from("profiles")
            .select("id, email, phone")
            .eq("phone", customerPhone)
            .eq("phone_verified", true)
            .maybeSingle();
          if (byPhone?.id) matchedProfile = byPhone as MatchedProfile;
        }
        if (!matchedProfile && hasEmail) {
          const { data: byEmail } = await serviceClient
            .from("profiles")
            .select("id, email, phone")
            .eq("email", customerEmail)
            .maybeSingle();
          if (byEmail?.id) {
            matchedProfile = byEmail as MatchedProfile;
          } else {
            const legacyRes = await serviceClient.rpc("check_profile_exists", { p_email: customerEmail });
            if (!legacyRes.error && legacyRes.data === true) {
              lookupFallbackVerified = true;
            }
          }
        }
        break;
      }

      if (attempt < 3) await new Promise((r) => setTimeout(r, attempt * 800));
    }
  }

  const status = (pass || (!isWalkIn && (matchedProfile || lookupFallbackVerified))) ? "verified" : "pending";
  const customerUserId: string | null = isWalkIn ? null : (matchedProfile?.id || null);
  const resolvedEmail: string | null = isWalkIn
    ? null
    : ((matchedProfile?.email || (hasEmail ? customerEmail : "")).trim().toLowerCase() || null);
  const resolvedPhone: string | null = isWalkIn
    ? null
    : ((matchedProfile?.phone || (hasPhone ? customerPhone : "")).trim() || null);

  // Fetch shop Ed25519 private_key via service_role AFTER active membership & location verification
  const { data: keyRow, error: keyError } = await serviceClient
    .from("shops")
    .select("private_key")
    .eq("id", shopId)
    .single();

  if (keyError || !keyRow?.private_key) {
    console.error("[issue-receipt] key fetch failed:", keyError);
    return json({ error: "shop_key_missing" }, 500, corsHeaders);
  }

  // Allocate receipt_number upfront so it is covered by the Ed25519 v2 signature
  const { data: allocatedNumber, error: allocError } = await serviceClient.rpc(
    "allocate_receipt_number",
  );
  const receiptNumber = Number(allocatedNumber);
  if (allocError || !Number.isFinite(receiptNumber) || receiptNumber <= 0) {
    console.error("[issue-receipt] allocate_receipt_number failed:", allocError);
    return json({ error: "db_error" }, 500, corsHeaders);
  }

  // Resolve canonical public seller profile & snapshot (strictly respects hidden contacts; never leaks private legal contacts)
  const { data: resolvedProfile, error: profErr } = await serviceClient.rpc(
    "resolve_shop_receipt_profile",
    { p_shop_id: shopId, p_location_id: targetLocation.id },
  );
  if (profErr || !resolvedProfile?.seller_snapshot) {
    console.error("[issue-receipt] resolve_shop_receipt_profile failed:", profErr);
    return json({ error: "db_error" }, 500, corsHeaders);
  }
  const sellerSnapshot = resolvedProfile.seller_snapshot as Record<string, unknown>;
  const resolvedLocationAddress = (typeof resolvedProfile.address === "string" && resolvedProfile.address.trim())
    ? resolvedProfile.address.trim()
    : (targetLocation.address || shop.address);
  // Strictly respect hidden mode (null stays null, never falls back to shop.contact_phone/contact_email)
  const resolvedLocationPhone: string | null = typeof resolvedProfile.public_phone === "string" && resolvedProfile.public_phone.trim()
    ? resolvedProfile.public_phone.trim()
    : null;
  const resolvedLocationEmail: string | null = typeof resolvedProfile.public_email === "string" && resolvedProfile.public_email.trim()
    ? resolvedProfile.public_email.trim()
    : null;

  const targetSigVersion: 3 | 4 = Deno.env.get("RECEIPT_SIG_VERSION") === "3" ? 3 : 4;

  let fiscalSignature: string;
  try {
    const privateKey = await importPrivateKey(keyRow.private_key);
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
    const signData = targetSigVersion === 4
      ? buildSignaturePayloadV4({
          taxId: null,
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
          sellerSnapshotHash: await hashSellerSnapshot(sellerSnapshot),
        })
      : buildSignaturePayloadV3({
          taxId: shop.tax_id,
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
    fiscalSignature = await signPayload(signData, privateKey);
  } catch (err) {
    console.error("[issue-receipt] signing failed:", err);
    return json({ error: "signing_failed" }, 500, corsHeaders);
  }

  let shortCode: string | null = generateShortCode(10);
  const claimToken: string | null = isWalkIn ? generateClaimToken(24) : null;

  const rpcParams = {
    p_shop_id: shopId,
    p_customer_email: resolvedEmail,
    p_net_total: netTotal,
    p_vat_amount: vatAmount,
    p_gross_total: grossTotal,
    p_purchase_date: purchaseDate,
    p_payment_method: paymentMethod,
    p_status: status,
    p_fiscal_hash: fiscalSignature,
    p_shop_name: shop.shop_name,
    p_tax_id: targetSigVersion === 4 ? null : (shop.tax_id ?? null),
    p_address: resolvedLocationAddress,
    p_logo_path: shop.logo_path,
    p_country: (resolvedProfile.country as string | null) ?? shop.country,
    p_currency: shopCurrency,
    p_pos_terminal_id: validatedPosTerminalId,
    p_pos_serial: posSerial,
    p_items: computedItems,
    p_receipt_number: receiptNumber,
    p_sig_version: targetSigVersion,
    p_idempotency_key: idempotencyKey,
    p_customer_phone: resolvedPhone,
    p_customer_user_id: customerUserId,
    p_short_code: shortCode,
    p_claim_token: claimToken,
    p_external_order_id: null,
    p_warranty_terms: snapshotWarrantyTerms,
    p_location_id: targetLocation.id,
    p_location_name: targetLocation.name,
    p_location_receipt_code: null,
    p_issued_by_user_id: callerUserId,
    p_issued_by_name: actorName,
    p_issued_by_role: actorRole,
    p_location_phone: resolvedLocationPhone,
    p_location_email: resolvedLocationEmail,
    p_seller_snapshot: targetSigVersion === 4 ? sellerSnapshot : null,
  };

  const writeReceipt = () => pass
    ? serviceClient.rpc("issue_buyer_pass_receipt", {
        p_actor: callerUserId, p_binding: body.pass_binding_id, p_draft: body.draft,
        p_digest: passDigest, p: rpcParams,
      })
    : serviceClient.rpc("issue_business_receipt", rpcParams);
  let { data: result, error: rpcError } = await writeReceipt();

  // Retry once if a rare unique collision happened on short_code (not idempotency_key)
  if (rpcError && String(rpcError.code || "") === "23505" && String(rpcError.message || "").includes("short_code")) {
    shortCode = generateShortCode(10);
    rpcParams.p_short_code = shortCode;
    ({ data: result, error: rpcError } = await writeReceipt());
  }

  if (pass) {
    if (result?.id && !rpcError) {
      const rpcObj = result as Record<string, unknown>;
      if (rpcObj.idempotent_replay === true) {
        const savedLookup = await findExistingReceiptById(serviceClient, String(rpcObj.id));
        if (!savedLookup.ok || !savedLookup.receipt?.id) {
          return json({ error: "issue_unknown" }, 503, corsHeaders);
        }
        const saved = savedLookup.receipt;
        return json(buildBuyerPassIssueResponse(rpcObj, {
          purchaseDate: saved.purchase_date ?? null,
          paymentMethod: saved.payment_method ?? null,
          shopName: saved.shop_name ?? null,
          address: saved.address ?? null,
          items: saved.receipt_items,
        }), 200, corsHeaders);
      }
      return json(buildBuyerPassIssueResponse(rpcObj, {
        purchaseDate,
        paymentMethod,
        shopName: shop.shop_name,
        address: resolvedLocationAddress,
        items: computedItems,
      }), 200, corsHeaders);
    }
    const reason = rpcError?.message || "";
    if (isCurrencyMismatchRpcError(rpcError)) {
      const freshCurrency = await fetchFreshShopCurrency(serviceClient, shopId, shopCurrency);
      return json({
        error: "currency_mismatch",
        expected_currency: freshCurrency,
        received_currency: clientExpectedCurrency ?? shopCurrency,
        receipt_exists: false,
      }, 409, corsHeaders);
    }
    if (["receipt_issue_cancelled","pass_unavailable","issue_conflict"].includes(reason)) {
      return json({error:reason},409,corsHeaders);
    }
    return json({error:"issue_unknown"},503,corsHeaders);
  }

  // Concurrent race handling: another identical request won the unique idempotency index.
  // Fail closed with 503 issue_unknown if the saved receipt or its items cannot be read.
  if (rpcError && String(rpcError.code || "") === "23505" && idempotencyKey) {
    const raceLookup = await findExistingIdempotentReceipt(serviceClient, shopId, idempotencyKey);
    if (!raceLookup.ok || !raceLookup.receipt?.id) {
      return json({ error: "issue_unknown" }, 503, corsHeaders);
    }
    const raceExisting = raceLookup.receipt;
    if (raceExisting.delivery_channel === "buyer_pass" && !cancelPendingIssue && !recovering) {
      return json({error:"issue_conflict"},409,corsHeaders);
    }
    return json(buildReplayIssueResponse(raceExisting), 200, corsHeaders);
  }

  if (rpcError || !result?.id) {
    const errMsg = String(rpcError?.message || "");
    if (isCurrencyMismatchRpcError(rpcError)) {
      const freshCurrency = await fetchFreshShopCurrency(serviceClient, shopId, shopCurrency);
      return json({
        error: "currency_mismatch",
        expected_currency: freshCurrency,
        received_currency: clientExpectedCurrency ?? shopCurrency,
        receipt_exists: false,
      }, 409, corsHeaders);
    }
    if (errMsg === "receipt_issue_cancelled") {
      return json({ error: "receipt_issue_cancelled" }, 409, corsHeaders);
    }
    if (errMsg.includes("LOCATION_ARCHIVED_OR_INVALID")) {
      return json({ error: "location_archived" }, 400, corsHeaders);
    }
    if (errMsg.includes("INVALID_POS_TERMINAL_LOCATION")) {
      return json({ error: "invalid_pos_terminal" }, 400, corsHeaders);
    }
    if (errMsg.includes("STAFF_LOCATION_FORBIDDEN") || errMsg.includes("STAFF_FORBIDDEN")) {
      return json({ error: "location_access_revoked" }, 403, corsHeaders);
    }
    console.error("[issue-receipt] db write failed:", rpcError);
    return json({ error: "db_error" }, 500, corsHeaders);
  }

  // Internal RPC idempotent replay (a concurrent request committed between the fast-path SELECT and lock_receipt_issue).
  // Fail-closed: once idempotent_replay === true is confirmed, NEVER fall through to email sending or fresh issuance.
  if (result.idempotent_replay === true) {
    const byKeyLookup: SavedReceiptLookupResult = idempotencyKey
      ? await findExistingIdempotentReceipt(serviceClient, shopId, idempotencyKey)
      : { ok: true, receipt: null };
    const savedLookup: SavedReceiptLookupResult = (byKeyLookup.ok && byKeyLookup.receipt?.id)
      ? byKeyLookup
      : await findExistingReceiptById(serviceClient, String(result.id));

    if (!savedLookup.ok || !savedLookup.receipt?.id) {
      console.error("[issue-receipt] idempotent replay read failed:", {
        receiptId: result.id,
        byKeyError: byKeyLookup.ok ? null : byKeyLookup.error,
        byIdError: savedLookup.ok ? null : savedLookup.error,
      });
      return json({ error: "issue_unknown" }, 503, corsHeaders);
    }

    const saved = savedLookup.receipt;
    if (saved.delivery_channel === "buyer_pass") {
      return json({ error: "issue_conflict" }, 409, corsHeaders);
    }
    return json(buildReplayIssueResponse(saved), 200, corsHeaders);
  }

  shortCode = (result.short_code as string | null) ?? shortCode;
  const claimExpiresAt = (result.claim_expires_at as string | null) ?? null;

  const emailResult = resolvedEmail
    ? await sendReceiptEmailWithQuota(serviceClient, {
        shopId,
        shopName: shop.shop_name,
        shopCountry: shop.country,
        shopLogoPath: shop.logo_path,
        dailyEmailLimit: shop.daily_email_limit,
        warrantyTerms: snapshotWarrantyTerms,
        replyTo: resolvedLocationEmail,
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

  return json(buildFreshIssueResponse({
    result: result as Record<string, unknown>,
    purchaseDate,
    paymentMethod,
    currency: shopCurrency,
    shopName: shop.shop_name,
    address: resolvedLocationAddress,
    targetLocationId: targetLocation.id,
    targetLocationName: targetLocation.name,
    resolvedLocationPhone,
    resolvedLocationEmail,
    actorName,
    actorRole,
    targetSigVersion,
    sellerSnapshot: targetSigVersion === 4 ? sellerSnapshot : null,
    warrantyTerms: snapshotWarrantyTerms,
    status,
    customerEmail: resolvedEmail,
    customerPhone: resolvedPhone,
    customerUserId,
    fiscalHash: fiscalSignature,
    netTotal,
    vatAmount,
    grossTotal,
    posSerial,
    shortCode,
    claimToken,
    claimExpiresAt,
    items: computedItems,
    emailResult,
  }), 200, corsHeaders);
});
