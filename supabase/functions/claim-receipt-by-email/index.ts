// supabase/functions/claim-receipt-by-email/index.ts
//
// Frictionless walk-in QR receipt claim by email (no OTP required at checkout):
// 1. Initial claim: validates one-time `claim_token`, binds receipt to `email`
//    (existing account -> verified + customer_user_id; new email -> pending for auto-bind on signup),
//    clears `claim_token`, sends Apple-style digital receipt email, and returns a 2-min single-use
//    HMAC-signed `correction_token` (for pending receipts) in case of a typo.
// 2. Correction: validates `correction_token`, updates `customer_email` once while still pending,
//    and resends the digital receipt email.

import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.49.1";
import { buildCorsHeaders } from "../_shared/cors.ts";
import { extractClientIp } from "../_shared/ip.ts";
import { sendReceiptEmailWithQuota, type ReceiptEmailItem } from "../_shared/receipt-email.ts";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const CORRECTION_TTL_MS = 2 * 60 * 1000; // 2 minutes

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

function toBase64Url(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function fromBase64Url(str: string): Uint8Array {
  const padded = str.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((str.length + 3) % 4);
  const bin = atob(padded);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function timingSafeEqual(a: string, b: string): boolean {
  if (!a || !b || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

async function hmacSign(data: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(`valuon-claim-corr:${SERVICE_ROLE_KEY}`),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(data));
  return toBase64Url(new Uint8Array(sig));
}

async function createCorrectionToken(receiptId: string, prevEmail: string): Promise<string> {
  const payload = JSON.stringify({
    r: receiptId,
    e: prevEmail,
    exp: Date.now() + CORRECTION_TTL_MS,
  });
  const encoded = toBase64Url(new TextEncoder().encode(payload));
  const sig = await hmacSign(encoded);
  return `${encoded}.${sig}`;
}

async function verifyCorrectionToken(token: string): Promise<{ r: string; e: string; exp: number } | null> {
  const parts = token.split(".");
  if (parts.length !== 2) return null;
  const [encoded, sig] = parts;
  if (!encoded || !sig) return null;
  const expected = await hmacSign(encoded);
  if (!timingSafeEqual(sig, expected)) return null;
  try {
    const parsed = JSON.parse(new TextDecoder().decode(fromBase64Url(encoded)));
    if (
      !parsed ||
      typeof parsed.r !== "string" ||
      typeof parsed.e !== "string" ||
      typeof parsed.exp !== "number" ||
      parsed.exp < Date.now()
    ) {
      return null;
    }
    return parsed as { r: string; e: string; exp: number };
  } catch {
    return null;
  }
}

async function findExistingProfileByEmail(
  // deno-lint-ignore no-explicit-any
  admin: any,
  email: string,
): Promise<{ id: string; email: string } | null> {
  try {
    const res = await admin.rpc("find_profile_by_contact", {
      p_email: email,
      p_phone: null,
    });
    if (!res.error) {
      const rows = Array.isArray(res.data) ? res.data : (res.data ? [res.data] : []);
      if (rows.length > 0 && rows[0]?.id) {
        return {
          id: String(rows[0].id),
          email: rows[0].email ? String(rows[0].email).trim().toLowerCase() : email,
        };
      }
    }
  } catch (_) { /* ignore and fallback */ }
  return null;
}

Deno.serve(async (req: Request) => {
  const corsHeaders = buildCorsHeaders(req);
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: corsHeaders });
  if (req.method !== "POST") return json({ ok: false, error: "method_not_allowed" }, 405, corsHeaders);

  let body: {
    claim_token?: string;
    correction_token?: string;
    email?: string;
    lang?: string;
  };
  try {
    body = await req.json();
  } catch {
    return json({ ok: false, error: "bad_request" }, 400, corsHeaders);
  }

  const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
  const claimToken = typeof body.claim_token === "string" ? body.claim_token.trim() : "";
  const correctionToken = typeof body.correction_token === "string" ? body.correction_token.trim() : "";
  const lang = typeof body.lang === "string" ? body.lang.trim().slice(0, 5) : null;

  if (!email || email.length > 254 || !EMAIL_REGEX.test(email)) {
    return json({ ok: false, error: "invalid_email" }, 400, corsHeaders);
  }
  if (!claimToken && !correctionToken) {
    return json({ ok: false, error: "invalid_token" }, 400, corsHeaders);
  }

  const admin = createClient(SUPABASE_URL, SERVICE_ROLE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const clientIp = extractClientIp(req) || "unknown";
  const { data: rlAllowed, error: rlErr } = await admin.rpc("check_and_log_rate_limit", {
    p_bucket: "claim_receipt_email",
    p_subject: clientIp,
    p_limit: 8,
    p_window: "00:05:00",
  });
  if (rlErr) {
    console.error("[claim-receipt-by-email] rate limit check failed:", rlErr.message);
  } else if (rlAllowed === false) {
    return json({ ok: false, error: "rate_limited" }, 429, corsHeaders);
  }

  const selectCols =
    "id, shop_id, receipt_number, sig_version, warranty_terms, status, lifecycle_status, customer_user_id, customer_email, gross_total, currency, purchase_date, short_code, claim_token, claim_expires_at, shop_name, country, logo_path, receipt_items(item_name, item_kind, serial_number, qty, gross_total, warranty_months, warranty_days, sort_order)";

  const resolveSnapshotWarrantyTerms = (
    receiptRow: { sig_version?: unknown; warranty_terms?: unknown },
    shopRow: { warranty_terms?: unknown } | null | undefined,
  ): string | null => {
    const receiptTerms = typeof receiptRow.warranty_terms === "string" && receiptRow.warranty_terms.trim()
      ? receiptRow.warranty_terms.trim().slice(0, 350)
      : null;
    if (Number(receiptRow.sig_version ?? 1) >= 3) {
      return receiptTerms;
    }
    if (receiptTerms) return receiptTerms;
    return typeof shopRow?.warranty_terms === "string" && shopRow.warranty_terms.trim()
      ? shopRow.warranty_terms.trim().slice(0, 350)
      : null;
  };

  // === MODE B: One-time 2-minute email correction ===
  if (correctionToken) {
    const verified = await verifyCorrectionToken(correctionToken);
    if (!verified) {
      return json({ ok: false, error: "correction_expired" }, 400, corsHeaders);
    }
    if (verified.e === email) {
      return json({ ok: false, error: "same_email" }, 400, corsHeaders);
    }

    const { data: rec, error: recErr } = await admin
      .from("business_receipts")
      .select(selectCols)
      .eq("id", verified.r)
      .maybeSingle();

    if (recErr || !rec) {
      return json({ ok: false, error: "invalid_or_claimed" }, 404, corsHeaders);
    }
    if (
      rec.customer_user_id !== null ||
      rec.status !== "pending" ||
      String(rec.customer_email || "").trim().toLowerCase() !== verified.e
    ) {
      return json({ ok: false, error: "correction_unavailable" }, 409, corsHeaders);
    }
    const lc = String(rec.lifecycle_status || "active").toLowerCase();
    if (lc === "voided" || lc === "refunded") {
      return json({ ok: false, error: "receipt_inactive" }, 400, corsHeaders);
    }

    const matchedProfile = await findExistingProfileByEmail(admin, email);
    const nextEmail = matchedProfile?.email || email;

    const { data: updated, error: updErr } = await admin
      .from("business_receipts")
      .update({
        customer_email: nextEmail,
        customer_user_id: matchedProfile ? matchedProfile.id : null,
        status: matchedProfile ? "verified" : "pending",
      })
      .eq("id", rec.id)
      .is("customer_user_id", null)
      .eq("status", "pending")
      .select("id")
      .maybeSingle();

    if (updErr || !updated?.id) {
      return json({ ok: false, error: "correction_unavailable" }, 409, corsHeaders);
    }

    const { data: shop } = await admin
      .from("shops")
      .select("shop_name, country, logo_path, contact_email, daily_email_limit, warranty_terms")
      .eq("id", rec.shop_id)
      .maybeSingle();

    const items = Array.isArray(rec.receipt_items)
      ? ([...rec.receipt_items] as Array<ReceiptEmailItem & { sort_order?: number }>)
          .sort((a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0))
      : [];

    const emailResult = await sendReceiptEmailWithQuota(admin, {
      shopId: String(rec.shop_id),
      shopName: String(shop?.shop_name || rec.shop_name || "Merchant"),
      shopCountry: shop?.country || rec.country || null,
      shopLogoPath: shop?.logo_path || rec.logo_path || null,
      dailyEmailLimit: typeof shop?.daily_email_limit === "number" ? shop.daily_email_limit : null,
      warrantyTerms: resolveSnapshotWarrantyTerms(rec, shop),
      replyTo: shop?.contact_email || null,
      lang,
      toEmail: nextEmail,
      receiptNumber: Number(rec.receipt_number),
      currency: String(rec.currency || "EUR"),
      grossTotal: Number(rec.gross_total || 0),
      purchaseDate: String(rec.purchase_date || ""),
      shortCode: rec.short_code ? String(rec.short_code) : null,
      claimToken: null,
      items,
    });

    return json({
      ok: true,
      email: nextEmail,
      corrected: true,
      email_sent: emailResult.sent,
    }, 200, corsHeaders);
  }

  // === MODE A: Initial walk-in QR claim by email ===
  if (claimToken.length < 16) {
    return json({ ok: false, error: "invalid_token" }, 400, corsHeaders);
  }

  const { data: rec, error: recErr } = await admin
    .from("business_receipts")
    .select(selectCols)
    .eq("claim_token", claimToken)
    .maybeSingle();

  if (recErr || !rec) {
    return json({ ok: false, error: "invalid_or_claimed" }, 404, corsHeaders);
  }
  if (rec.customer_user_id !== null) {
    return json({ ok: false, error: "already_claimed" }, 409, corsHeaders);
  }
  const lc = String(rec.lifecycle_status || "active").toLowerCase();
  if (lc === "voided" || lc === "refunded" || rec.status === "voided") {
    return json({ ok: false, error: "receipt_inactive" }, 400, corsHeaders);
  }
  if (rec.claim_expires_at && new Date(String(rec.claim_expires_at)).getTime() < Date.now()) {
    return json({ ok: false, error: "expired" }, 410, corsHeaders);
  }

  const matchedProfile = await findExistingProfileByEmail(admin, email);
  const resolvedEmail = matchedProfile?.email || email;

  const { data: updated, error: updErr } = await admin
    .from("business_receipts")
    .update({
      customer_email: resolvedEmail,
      customer_user_id: matchedProfile ? matchedProfile.id : null,
      status: matchedProfile ? "verified" : "pending",
      claim_token: null,
      claimed_at: new Date().toISOString(),
    })
    .eq("id", rec.id)
    .eq("claim_token", claimToken)
    .is("customer_user_id", null)
    .select("id")
    .maybeSingle();

  if (updErr || !updated?.id) {
    return json({ ok: false, error: "already_claimed" }, 409, corsHeaders);
  }

  const { data: shop } = await admin
    .from("shops")
    .select("shop_name, country, logo_path, contact_email, daily_email_limit, warranty_terms")
    .eq("id", rec.shop_id)
    .maybeSingle();

  const items = Array.isArray(rec.receipt_items)
    ? ([...rec.receipt_items] as Array<ReceiptEmailItem & { sort_order?: number }>)
        .sort((a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0))
    : [];

  const emailResult = await sendReceiptEmailWithQuota(admin, {
    shopId: String(rec.shop_id),
    shopName: String(shop?.shop_name || rec.shop_name || "Merchant"),
    shopCountry: shop?.country || rec.country || null,
    shopLogoPath: shop?.logo_path || rec.logo_path || null,
    dailyEmailLimit: typeof shop?.daily_email_limit === "number" ? shop.daily_email_limit : null,
    warrantyTerms: resolveSnapshotWarrantyTerms(rec, shop),
    replyTo: shop?.contact_email || null,
    lang,
    toEmail: resolvedEmail,
    receiptNumber: Number(rec.receipt_number),
    currency: String(rec.currency || "EUR"),
    grossTotal: Number(rec.gross_total || 0),
    purchaseDate: String(rec.purchase_date || ""),
    shortCode: rec.short_code ? String(rec.short_code) : null,
    claimToken: null,
    items,
  });

  // Only issue a 2-minute correction token when pending (not linked to an existing verified user)
  const nextCorrectionToken = matchedProfile
    ? null
    : await createCorrectionToken(String(rec.id), resolvedEmail);

  return json({
    ok: true,
    email: resolvedEmail,
    email_sent: emailResult.sent,
    correction_token: nextCorrectionToken,
  }, 200, corsHeaders);
});
