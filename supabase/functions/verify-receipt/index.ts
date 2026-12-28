// supabase/functions/verify-receipt/index.ts
//
// Серверная верификация чека Valuon по криптографической подписи Ed25519
// (поддержка sig_version = 1 и sig_version = 2 без downgrade).
//
// Деплой: supabase functions deploy verify-receipt --no-verify-jwt

import { createClient } from "https://esm.sh/@supabase/supabase-js@2.49.1";
import { buildCorsHeaders } from "../_shared/cors.ts";
import { extractClientIp } from "../_shared/ip.ts";
import {
  buildSignaturePayloadV1,
  buildSignaturePayloadV2,
  buildSignaturePayloadV3,
  buildSignaturePayloadV4,
  hashSellerSnapshot,
  normalizeWarrantyTerms,
  type CanonicalItemV1,
  type CanonicalItemV2,
} from "../_shared/receipt-signature.ts";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const ANON_KEY = Deno.env.get("SUPABASE_ANON_KEY") || "";
const SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const FISCAL_HASH_REGEX = /^[A-Za-z0-9+/=_-]{40,256}$/;
const SHORT_CODE_REGEX = /^[A-Za-z0-9]{8,20}$/;

function base64ToArrayBuffer(base64: string): ArrayBuffer {
  let normalized = base64.replace(/-/g, "+").replace(/_/g, "/");
  const rem = normalized.length % 4;
  if (rem > 0) normalized += "=".repeat(4 - rem);
  const binary = atob(normalized);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes.buffer;
}

async function importPublicKey(base64Key: string): Promise<CryptoKey> {
  return await crypto.subtle.importKey(
    "spki",
    base64ToArrayBuffer(base64Key),
    { name: "Ed25519", namedCurve: "Ed25519" },
    true,
    ["verify"],
  );
}

async function verifySignature(
  data: string,
  signatureBase64: string,
  publicKey: CryptoKey,
): Promise<boolean> {
  const encoder = new TextEncoder();
  const dataBuffer = encoder.encode(data);
  const signatureBuffer = base64ToArrayBuffer(signatureBase64);
  return await crypto.subtle.verify("Ed25519", publicKey, signatureBuffer, dataBuffer);
}

async function safeMark(
  supabase: ReturnType<typeof createClient>,
  ipHash: string,
  valid: boolean,
) {
  try {
    await supabase.rpc("mark_last_verify_attempt", { p_ip_hash: ipHash, p_valid: valid });
  } catch (e) {
    console.error("[verify-receipt] mark attempt failed:", e);
  }
}

async function sha256Hex(input: string): Promise<string> {
  const data = new TextEncoder().encode(input);
  const hashBuffer = await crypto.subtle.digest("SHA-256", data);
  return Array.from(new Uint8Array(hashBuffer))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

function timingSafeEqual(a: string, b: string): boolean {
  if (!a || !b || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

function maskSerialNumber(raw: string): string {
  const chars = Array.from(raw.trim());
  const len = chars.length;
  if (len === 0) return "";
  if (len <= 4) return "•".repeat(len);
  const visibleCount = len <= 6 ? 2 : 4;
  const hiddenCount = Math.min(len - visibleCount, 12);
  return `${"•".repeat(hiddenCount)}${chars.slice(-visibleCount).join("")}`;
}

function json(body: unknown, status: number, corsHeaders: Record<string, string>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...corsHeaders,
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });
}

// ----------------------------------------------------------------------------
// Handler
// ----------------------------------------------------------------------------
Deno.serve(async (req: Request) => {
  const corsHeaders = buildCorsHeaders(req);

  if (req.method === "OPTIONS") {
    return new Response(null, { headers: corsHeaders });
  }

  if (req.method !== "POST") {
    return json({ valid: false, error: "method_not_allowed" }, 200, corsHeaders);
  }

  let body: { fiscal_hash?: string; short_code?: string; claim_token?: string };
  try {
    body = await req.json();
  } catch {
    return json({ valid: false, error: "bad_request" }, 200, corsHeaders);
  }

  let fiscalHash = (body.fiscal_hash || "").trim();
  let shortCode = typeof body.short_code === "string" ? body.short_code.trim() : "";
  const claimToken = typeof body.claim_token === "string" ? body.claim_token.trim() : "";

  // Защита: если клиент случайно передал URL целиком (?sig=..., #sig=..., или /r/<code>)
  if (!shortCode && fiscalHash) {
    const shortMatch = fiscalHash.match(/\/r\/([A-Za-z0-9]{8,20})(?:[?#/]|$)/i);
    if (shortMatch && shortMatch[1]) {
      shortCode = shortMatch[1].trim();
      fiscalHash = "";
    }
  }
  if (fiscalHash.includes("sig=") || fiscalHash.includes("seg=")) {
    const match = fiscalHash.match(/[?&#](?:sig|seg)=([^&#]+)/i);
    if (match && match[1]) {
      try {
        fiscalHash = decodeURIComponent(match[1]).trim();
      } catch {
        return json({ valid: false, error: "invalid_fiscal_hash" }, 200, corsHeaders);
      }
    }
  }

  if (!fiscalHash && !shortCode) {
    return json({ valid: false, error: "missing_fiscal_hash" }, 200, corsHeaders);
  }
  if (fiscalHash && !FISCAL_HASH_REGEX.test(fiscalHash)) {
    return json({ valid: false, error: "invalid_fiscal_hash" }, 200, corsHeaders);
  }
  if (shortCode && !SHORT_CODE_REGEX.test(shortCode)) {
    return json({ valid: false, error: "invalid_fiscal_hash" }, 200, corsHeaders);
  }

  const supabase = createClient(SUPABASE_URL, SERVICE_ROLE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  // --- Rate limit по доверенному IP (fail-closed) -----------------------
  const ip = extractClientIp(req) || "unknown";
  const ipSalt = (Deno.env.get("VERIFY_IP_SALT") || "").trim() || SERVICE_ROLE_KEY;
  const ipHash = await sha256Hex(`${ipSalt}:${ip}`);

  const rlKey = fiscalHash || `r:${shortCode}`;
  const { data: allowed, error: rlError } = await supabase.rpc(
    "check_and_log_verify_attempt",
    { p_ip_hash: ipHash, p_fiscal_hash: rlKey, p_limit: 20, p_window: "1 minute" },
  );

  if (rlError) {
    console.error("[verify-receipt] rate limit rpc error:", rlError);
    return json({ valid: false, error: "rate_limit_unavailable" }, 503, corsHeaders);
  }
  if (allowed !== true) {
    return json({ valid: false, error: "rate_limited" }, 200, corsHeaders);
  }

  // --- Получаем чек, позиции, lifecycle, метаданные и открытый ключ за 1 запрос (по fiscal_hash или short_code) ---
  const { data, error } = await supabase
    .rpc("verify_get_receipt", {
      p_fiscal_hash: fiscalHash || null,
      p_short_code: !fiscalHash && shortCode ? shortCode : null,
    })
    .maybeSingle();

  if (error) {
    console.error("[verify-receipt] db error:", error);
    return json({ valid: false, error: "internal_error" }, 500, corsHeaders);
  }

  if (!data?.found) {
    await safeMark(supabase, ipHash, false);
    return json({ valid: false, error: "not_found" }, 200, corsHeaders);
  }

  const receipt = data.receipt;
  const shop = data.shop;

  if (!shop?.public_key) {
    await safeMark(supabase, ipHash, false);
    return json({ valid: false, error: "shop_key_missing" }, 200, corsHeaders);
  }

  if (!Array.isArray(receipt.items) || receipt.items.length === 0) {
    await safeMark(supabase, ipHash, false);
    return json({ valid: false, error: "no_line_items" }, 200, corsHeaders);
  }

  try {
    const publicKey = await importPublicKey(shop.public_key);
    const sigVersion = Number(receipt.sig_version ?? 1);

    let signData: string;
    if (sigVersion === 4 || sigVersion === 3 || sigVersion === 2) {
      const itemsV2: CanonicalItemV2[] = receipt.items.map((it: Record<string, unknown>) => ({
        itemName: it.item_name,
        itemKind: it.item_kind,
        serialNumber: it.serial_number ?? null,
        qty: it.qty,
        unitPrice: it.unit_price,
        discountRate: it.discount_rate,
        vatRate: it.vat_rate,
        warrantyMonths: it.warranty_months,
        warrantyDays: it.warranty_days,
        netTotal: it.net_total,
        vatAmount: it.vat_amount,
      }));

      if (sigVersion === 4) {
        if (!receipt.seller_snapshot || typeof receipt.seller_snapshot !== "object" || Array.isArray(receipt.seller_snapshot)) {
          await safeMark(supabase, ipHash, false);
          return json({ valid: false, error: "seller_snapshot_missing" }, 200, corsHeaders);
        }
        const sellerSnapshotHash = await hashSellerSnapshot(receipt.seller_snapshot);
        signData = buildSignaturePayloadV4({
          taxId: receipt.tax_id ?? null,
          receiptNumber: receipt.receipt_number,
          currency: receipt.currency,
          posSerial: receipt.pos_serial ?? null,
          paymentMethod: receipt.payment_method,
          purchaseDate: receipt.purchase_date,
          items: itemsV2,
          netTotal: receipt.net_total,
          vatAmount: receipt.vat_amount,
          grossTotal: receipt.gross_total,
          warrantyTerms: receipt.warranty_terms ?? null,
          sellerSnapshotHash,
        });
      } else {
        signData = sigVersion === 3
          ? buildSignaturePayloadV3({
              taxId: receipt.tax_id ?? shop.tax_id,
              receiptNumber: receipt.receipt_number,
              currency: receipt.currency,
              posSerial: receipt.pos_serial ?? null,
              paymentMethod: receipt.payment_method,
              purchaseDate: receipt.purchase_date,
              items: itemsV2,
              netTotal: receipt.net_total,
              vatAmount: receipt.vat_amount,
              grossTotal: receipt.gross_total,
              warrantyTerms: receipt.warranty_terms ?? null,
            })
          : buildSignaturePayloadV2({
              taxId: receipt.tax_id ?? shop.tax_id,
              receiptNumber: receipt.receipt_number,
              currency: receipt.currency,
              posSerial: receipt.pos_serial ?? null,
              paymentMethod: receipt.payment_method,
              purchaseDate: receipt.purchase_date,
              items: itemsV2,
              netTotal: receipt.net_total,
              vatAmount: receipt.vat_amount,
              grossTotal: receipt.gross_total,
            });
      }
    } else if (sigVersion === 1) {
      const itemsV1: CanonicalItemV1[] = receipt.items.map((it: Record<string, unknown>) => ({
        itemName: it.item_name,
        qty: it.qty,
        unitPrice: it.unit_price,
        vatRate: it.vat_rate,
        warrantyMonths: it.warranty_months,
        netTotal: it.net_total,
        vatAmount: it.vat_amount,
      }));

      signData = buildSignaturePayloadV1({
        taxId: receipt.tax_id ?? shop.tax_id,
        purchaseDate: receipt.purchase_date,
        items: itemsV1,
        netTotal: receipt.net_total,
        vatAmount: receipt.vat_amount,
        grossTotal: receipt.gross_total,
      });
    } else {
      await safeMark(supabase, ipHash, false);
      return json({ valid: false, error: "unsupported_sig_version" }, 200, corsHeaders);
    }

    const isValid = await verifySignature(signData, receipt.fiscal_hash, publicKey);
    await safeMark(supabase, ipHash, isValid);

    if (!isValid) {
      return json({ valid: false, error: "signature_invalid" }, 200, corsHeaders);
    }

    const responseRefundEvents = Array.isArray(receipt.refund_events)
      ? receipt.refund_events
          .filter((ev: unknown): ev is Record<string, unknown> => Boolean(ev && typeof ev === "object"))
          .filter((ev) => ev.event_type === "partially_refunded" || ev.event_type === "refunded" || ev.event_type === "voided")
          .map((ev) => ({
            eventType: String(ev.event_type),
            amountDelta: Number(ev.amount_delta ?? 0) || 0,
            passVerified: Boolean(ev.pass_verified),
            createdAt: typeof ev.created_at === "string" ? ev.created_at : null,
          }))
      : [];

    let claimable = false;
    let alreadyClaimed = false;
    let isOwner = false;
    let resolvedShortCode: string | null = shortCode || null;

    // Optional caller identity check (if Authorization Bearer JWT is provided)
    let callerUserId: string | null = null;
    let callerEmail: string | null = null;
    const authHeader = (req.headers.get("Authorization") || "").trim();
    if (authHeader.startsWith("Bearer ") && ANON_KEY) {
      const jwt = authHeader.slice(7).trim();
      if (jwt) {
        try {
          const userClient = createClient(SUPABASE_URL, ANON_KEY, {
            auth: { persistSession: false, autoRefreshToken: false },
            global: { headers: { Authorization: authHeader } },
          });
          const { data: userData } = await userClient.auth.getUser(jwt);
          if (userData?.user?.id) {
            callerUserId = userData.user.id;
            callerEmail = userData.user.email ? userData.user.email.trim().toLowerCase() : null;
          }
        } catch (_) { /* ignore invalid/expired caller token on public verify */ }
      }
    }

    const snap = (receipt.seller_snapshot && typeof receipt.seller_snapshot === "object" && !Array.isArray(receipt.seller_snapshot))
      ? (receipt.seller_snapshot as Record<string, Record<string, unknown>>)
      : null;

    let shopTaxId: string | null = sigVersion >= 4
      ? (receipt.tax_id ?? null)
      : (receipt.tax_id ?? shop.tax_id ?? null);
    const snapShopName = typeof snap?.business?.name === "string" && snap.business.name.trim()
      ? snap.business.name.trim()
      : null;
    const snapAddress = typeof snap?.location?.address === "string" && snap.location.address.trim()
      ? snap.location.address.trim()
      : null;
    const snapCountry = typeof snap?.location?.country === "string" && snap.location.country.trim()
      ? snap.location.country.trim()
      : (typeof snap?.business?.country === "string" && snap.business.country.trim() ? snap.business.country.trim() : null);

    const shopAddress: string | null = snapAddress ?? (typeof receipt.address === "string" && receipt.address.trim()
      ? receipt.address.trim()
      : null);
    const shopCountry: string | null = snapCountry ?? (typeof receipt.country === "string" && receipt.country.trim()
      ? receipt.country.trim()
      : null);

    if (!resolvedShortCode && typeof receipt.short_code === "string") {
      resolvedShortCode = receipt.short_code;
    }
    if (typeof receipt.tax_id === "string" && receipt.tax_id.trim()) {
      shopTaxId = receipt.tax_id.trim();
    }
    if (callerUserId) {
      if (receipt.customer_user_id && String(receipt.customer_user_id) === callerUserId) {
        isOwner = true;
      } else if (
        !receipt.customer_user_id &&
        callerEmail &&
        typeof receipt.customer_email === "string" &&
        receipt.customer_email.trim().toLowerCase() === callerEmail
      ) {
        isOwner = true;
      }
    }
    if (claimToken) {
      if (receipt.customer_user_id) {
        alreadyClaimed = true;
      } else {
        const lc = String(receipt.lifecycle_status ?? "active");
        const notClosed = lc !== "voided" && lc !== "refunded" && receipt.status !== "voided";
        const expMs = receipt.claim_expires_at ? Date.parse(String(receipt.claim_expires_at)) : NaN;
        const notExpired = !receipt.claim_expires_at || (Number.isFinite(expMs) && expMs > Date.now());
        if (notClosed && notExpired && typeof receipt.claim_token === "string" && timingSafeEqual(claimToken, receipt.claim_token)) {
          claimable = true;
        }
      }
    }

    let isShopOwner = false;
    let isShopStaff = false;
    if (receipt.id && callerUserId) {
      try {
        const { data: recShop } = await supabase
          .from("business_receipts")
          .select("shop_id, location_id, shops!inner(owner_id)")
          .eq("id", receipt.id)
          .maybeSingle();
        const shopRow = (recShop as { shop_id?: string; location_id?: string | null; shops?: { owner_id?: string } } | null);
        if (shopRow?.shops?.owner_id && String(shopRow.shops.owner_id) === callerUserId) {
          isShopOwner = true;
        } else if (shopRow?.shop_id) {
          const { data: canAccess } = await supabase.rpc("user_can_access_location", {
            p_shop_id: shopRow.shop_id,
            p_location_id: shopRow.location_id ?? null,
            p_user_id: callerUserId,
            p_roles: ["manager", "cashier"],
          });
          if (canAccess === true) {
            isShopStaff = true;
          }
        }
      } catch (_) { /* ignore */ }
    }

    // Only authenticated receipt owner or authorized shop staff (owner/manager/cashier of location)
    // can view full IMEI / serial numbers. Public /verify responses return a masked serial.
    const canManageShopReceipt = isShopOwner || isShopStaff;
    const canViewFullSerial = isOwner || canManageShopReceipt;
    const responseItems = receipt.items.map((it: Record<string, unknown>) => {
      const rawSerial = typeof it.serial_number === "string" && it.serial_number.trim()
        ? it.serial_number.trim()
        : null;
      const serialMasked = Boolean(rawSerial && !canViewFullSerial);
      return {
        item_name: it.item_name,
        item_kind: it.item_kind === "service" ? "service" : "product",
        serial_number: rawSerial ? (canViewFullSerial ? rawSerial : maskSerialNumber(rawSerial)) : null,
        serial_masked: serialMasked,
        qty: it.qty,
        unit_price: it.unit_price,
        warranty_months: it.warranty_months,
        warranty_days: Number(it.warranty_days ?? 0) || 0,
        gross_total: it.gross_total,
        refunded_qty: Number(it.refunded_qty ?? 0) || 0,
      };
    });

    // For sig_version >= 3, warranty_terms is cryptographically bound to the receipt snapshot.
    // Never fall back to live shop.warranty_terms for v3 receipts (even if NULL).
    const resolvedWarrantyTerms = sigVersion >= 3
      ? normalizeWarrantyTerms(receipt.warranty_terms)
      : (normalizeWarrantyTerms(receipt.warranty_terms) ?? normalizeWarrantyTerms(shop.warranty_terms));

    const rawSig = String(receipt.fiscal_hash || "").trim();
    const sigFingerprint = rawSig.length > 24
      ? `${rawSig.slice(0, 14)}…${rawSig.slice(-8)}`
      : (rawSig || null);

    // Клиенту отдаём только то, что нужно для отображения результата —
    // без public_key, без сырой подписи, без внутренних id и контактов покупателя.
    // ownerReceiptId отдаётся только подтверждённому владельцу магазина для быстрого перехода в возврат/аннулирование.
    return json({
      valid: true,
      isOwner,
      isShopOwner: canManageShopReceipt,
      isShopStaff,
      ownerReceiptId: canManageShopReceipt ? receipt.id : null,
      claimable,
      alreadyClaimed,
      receipt: {
        receiptNumber: receipt.receipt_number,
        locationName: snap?.location?.name ?? receipt.location_name ?? null,
        locationPhone: snap ? (snap.location?.phone ?? null) : (receipt.location_phone ?? null),
        locationEmail: snap ? (snap.location?.email ?? null) : (receipt.location_email ?? null),
        locationReceiptCode: receipt.location_receipt_code ?? null,
        issuedByName: canManageShopReceipt ? (receipt.issued_by_name ?? null) : null,
        sellerSnapshot: snap ?? null,
        shortCode: resolvedShortCode,
        sigFingerprint,
        sigVersion,
        purchaseDate: receipt.purchase_date,
        paymentMethod: receipt.payment_method,
        status: receipt.status,
        lifecycleStatus: receipt.lifecycle_status ?? "active",
        statusChangedAt: receipt.status_changed_at ?? null,
        statusReason: receipt.status_reason ?? null,
        refundedAmount: Number(receipt.refunded_amount ?? 0) || 0,
        refundPassVerified: Boolean(receipt.refund_pass_verified),
        refundEvents: responseRefundEvents,
        posSerial: receipt.pos_serial ?? null,
        netTotal: receipt.net_total,
        vatAmount: receipt.vat_amount,
        grossTotal: receipt.gross_total,
        currency: receipt.currency,
        warrantyTerms: resolvedWarrantyTerms,
        items: responseItems,
      },
      shop: {
        shopName: snapShopName ?? receipt.shop_name ?? shop.shop_name,
        logoPath: shop.logo_path ?? null,
        taxId: shopTaxId,
        address: shopAddress,
        country: shopCountry,
        warrantyTerms: resolvedWarrantyTerms,
      },
    }, 200, corsHeaders);
  } catch (err) {
    console.error("[verify-receipt] verification error:", err);
    await safeMark(supabase, ipHash, false);
    return json({ valid: false, error: "verification_failed" }, 200, corsHeaders);
  }
});
