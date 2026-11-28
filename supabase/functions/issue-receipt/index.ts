// supabase/functions/issue-receipt/index.ts
//
// Серверная выписка и подпись чека Valuon
// Деплой: supabase functions deploy issue-receipt

import { createClient } from "https://esm.sh/@supabase/supabase-js@2.49.1";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const ANON_KEY = Deno.env.get("SUPABASE_ANON_KEY")!;
const SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;

const DEFAULT_ALLOWED_ORIGINS = [
  "https://valuon.online",
  "https://www.valuon.online",
  "https://valuon.vercel.app",
  "https://valuon.app",
  "https://www.valuon.app",
];

function buildCorsHeaders(req: Request): Record<string, string> {
  const origin = req.headers.get("origin") || "";
  const allowEnv = Deno.env.get("ALLOWED_ORIGINS") || "";
  const allowedList = allowEnv
    ? allowEnv.split(",").map((s) => s.trim()).filter(Boolean)
    : DEFAULT_ALLOWED_ORIGINS;

  const isLocalDev = /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(origin);
  const isVercelPreview = !allowEnv && /^https:\/\/[a-z0-9-]+\.vercel\.app$/i.test(origin);

  const allowOrigin = (origin && (allowedList.includes(origin) || isVercelPreview || isLocalDev))
    ? origin
    : allowedList[0];

  return {
    "Access-Control-Allow-Origin": allowOrigin,
    "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Vary": "Origin",
  };
}

const canonicalAmount = (value: unknown): string => {
  const num = typeof value === "number" ? value : parseFloat(String(value));
  return Number.isFinite(num) ? num.toFixed(2) : "0.00";
};

const canonicalDate = (value: unknown): string => {
  if (!value) return "";
  const str = String(value);
  const isoLike = str.match(/^\d{4}-\d{2}-\d{2}/);
  if (isoLike) return isoLike[0];
  const parsed = new Date(str);
  return Number.isNaN(parsed.getTime()) ? str : parsed.toISOString().slice(0, 10);
};

const canonicalItemName = (value: unknown): string =>
  encodeURIComponent(String(value ?? "").trim()).replace(/~/g, "%7E");

interface CanonicalItem {
  itemName: unknown;
  qty: unknown;
  unitPrice: unknown;
  vatRate: unknown;
  warrantyMonths: unknown;
  netTotal: unknown;
  vatAmount: unknown;
}

const canonicalItemLine = (item: CanonicalItem): string =>
  [
    canonicalItemName(item.itemName),
    String(item.qty ?? ""),
    canonicalAmount(item.unitPrice),
    canonicalAmount(item.vatRate ?? 0),
    String(item.warrantyMonths ?? 0),
    canonicalAmount(item.netTotal),
    canonicalAmount(item.vatAmount),
  ].join("~");

function buildSignaturePayload(params: {
  taxId: unknown;
  purchaseDate: unknown;
  items: CanonicalItem[];
  netTotal: unknown;
  vatAmount: unknown;
  grossTotal: unknown;
}): string {
  const itemsPart = (params.items || []).map(canonicalItemLine).join(";");
  return [
    String(params.taxId ?? ""),
    itemsPart,
    canonicalAmount(params.netTotal),
    canonicalAmount(params.vatAmount),
    canonicalAmount(params.grossTotal),
    canonicalDate(params.purchaseDate),
  ].join("|");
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
  const encoder = new TextEncoder();
  const signature = await crypto.subtle.sign("Ed25519", privateKey, encoder.encode(data));
  return arrayBufferToBase64(signature);
}

interface ItemInput {
  item_name: string;
  item_kind?: string | null;
  qty: number;
  unit_price: number;
  vat_rate: number;
  warranty_months: number;
  discount: number;
  category: string | null;
}

interface IssuePayload {
  shop_id: string;
  customer_email?: string | null;
  customer_phone?: string | null;
  purchase_date: string;
  payment_method: string;
  pos_terminal_id: string | null;
  items: ItemInput[];
}

interface MatchedProfile {
  id: string;
  email: string | null;
  phone: string | null;
}

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const E164_REGEX = /^\+[1-9]\d{6,14}$/;
const PENDING_PHONE_EMAIL_PLACEHOLDER = "phone-pending@valuon.invalid";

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

Deno.serve(async (req: Request) => {
  const corsHeaders = buildCorsHeaders(req);

  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });
  if (req.method !== "POST") return json({ error: "method_not_allowed" }, 405, corsHeaders);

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

  let body: Partial<IssuePayload>;
  try {
    body = await req.json();
  } catch {
    return json({ error: "bad_request" }, 400, corsHeaders);
  }

  const shopId = String(body.shop_id || "").trim();
  const customerEmail = typeof body.customer_email === "string"
    ? body.customer_email.trim().toLowerCase()
    : "";
  const customerPhone = typeof body.customer_phone === "string"
    ? body.customer_phone.trim()
    : "";
  const purchaseDate = String(body.purchase_date || "");
  const paymentMethod = String(body.payment_method || "");
  const items = Array.isArray(body.items) ? body.items : [];

  const hasEmail = customerEmail.length > 0;
  const hasPhone = customerPhone.length > 0;

  if (!shopId || !purchaseDate || !paymentMethod || (!hasEmail && !hasPhone)) {
    return json({ error: "validation_failed" }, 400, corsHeaders);
  }
  if (hasEmail && !EMAIL_REGEX.test(customerEmail)) {
    return json({ error: "validation_failed" }, 400, corsHeaders);
  }
  if (hasPhone && !E164_REGEX.test(customerPhone)) {
    return json({ error: "validation_failed" }, 400, corsHeaders);
  }
  if (items.length === 0) {
    return json({ error: "no_items" }, 400, corsHeaders);
  }
  for (const it of items) {
    const qty = Number(it.qty);
    const unitPrice = Number(it.unit_price);
    const warranty = Number(it.warranty_months);
    if (
      !it.item_name ||
      !Number.isFinite(qty) || qty <= 0 ||
      !Number.isFinite(unitPrice) || unitPrice < 0 ||
      !Number.isFinite(warranty) || warranty < 0
    ) {
      return json({ error: "validation_failed" }, 400, corsHeaders);
    }
  }

  const { data: shop, error: shopError } = await userClient
    .from("shops")
    .select("id, shop_name, tax_id, address, country, currency, logo_path, owner_id")
    .eq("id", shopId)
    .single();

  if (shopError || !shop) {
    return json({ error: "shop_not_found" }, 404, corsHeaders);
  }

  let posSerial: string | null = null;
  const posTerminalId = body.pos_terminal_id ? String(body.pos_terminal_id) : null;
  if (posTerminalId) {
    const { data: term } = await userClient
      .from("pos_terminals")
      .select("id, serial_number, is_active")
      .eq("id", posTerminalId)
      .eq("shop_id", shopId)
      .maybeSingle();
    if (term?.is_active) posSerial = term.serial_number;
  }

  const computedItems = items.map((it, index) => {
    const qty = Number(it.qty);
    const unitPrice = Number(it.unit_price);
    let vatRate = Number(it.vat_rate);
    if (!Number.isFinite(vatRate) || vatRate < 0) vatRate = 0;
    if (vatRate > 100) vatRate = 100;
    let warrantyMonths = Number(it.warranty_months);
    if (!Number.isFinite(warrantyMonths) || warrantyMonths < 0) warrantyMonths = 0;
    let discount = Number(it.discount);
    if (!Number.isFinite(discount) || discount < 0) discount = 0;
    if (discount > 100) discount = 100;

    const baseTotal = qty * unitPrice;
    const discountAmount = baseTotal * (discount / 100);
    const netTotal = baseTotal - discountAmount;
    const vatAmount = netTotal * (vatRate / 100);
    const grossTotal = netTotal + vatAmount;

    return {
      item_name: String(it.item_name).trim(),
      item_kind: it.item_kind === 'service' ? 'service' : 'product',
      qty,
      unit_price: unitPrice,
      vat_rate: vatRate,
      warranty_months: warrantyMonths,
      discount_rate: discount,
      category: it.category ? String(it.category).trim() : null,
      net_total: netTotal,
      vat_amount: vatAmount,
      gross_total: grossTotal,
      sort_order: index,
    };
  });

  const netTotal = computedItems.reduce((s, it) => s + it.net_total, 0);
  const vatAmount = computedItems.reduce((s, it) => s + it.vat_amount, 0);
  const grossTotal = netTotal + vatAmount;

  const serviceClient = createClient(SUPABASE_URL, SERVICE_ROLE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  let matchedProfile: MatchedProfile | null = null;
  let lookupFallbackVerified = false;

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
          .maybeSingle();
        if (byPhone?.id) matchedProfile = byPhone as MatchedProfile;
      }
      if (!matchedProfile && hasEmail) {
        const { data: byEmail } = await serviceClient
          .from("profiles")
          .select("id, email, phone")
          .ilike("email", customerEmail)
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

  const status = (matchedProfile || lookupFallbackVerified) ? "verified" : "pending";
  const customerUserId: string | null = matchedProfile?.id || null;
  const resolvedEmail: string | null =
    (matchedProfile?.email || (hasEmail ? customerEmail : "")).trim().toLowerCase() || null;
  const resolvedPhone: string | null =
    (matchedProfile?.phone || (hasPhone ? customerPhone : "")).trim() || null;

  const { data: keyRow, error: keyError } = await serviceClient
    .from("shops")
    .select("private_key")
    .eq("id", shopId)
    .single();

  if (keyError || !keyRow?.private_key) {
    console.error("[issue-receipt] key fetch failed:", keyError);
    return json({ error: "shop_key_missing" }, 500, corsHeaders);
  }

  let fiscalSignature: string;
  try {
    const privateKey = await importPrivateKey(keyRow.private_key);
    const signData = buildSignaturePayload({
      taxId: shop.tax_id,
      purchaseDate,
      items: computedItems.map((it) => ({
        itemName: it.item_name,
        qty: it.qty,
        unitPrice: it.unit_price,
        vatRate: it.vat_rate,
        warrantyMonths: it.warranty_months,
        netTotal: it.net_total,
        vatAmount: it.vat_amount,
      })),
      netTotal,
      vatAmount,
      grossTotal,
    });
    fiscalSignature = await signPayload(signData, privateKey);
  } catch (err) {
    console.error("[issue-receipt] signing failed:", err);
    return json({ error: "signing_failed" }, 500, corsHeaders);
  }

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
    p_tax_id: shop.tax_id,
    p_address: shop.address,
    p_logo_path: shop.logo_path,
    p_country: shop.country,
    p_currency: shop.currency || "EUR",
    p_pos_terminal_id: posTerminalId,
    p_pos_serial: posSerial,
    p_items: computedItems,
  };

  let { data: result, error: rpcError } = await serviceClient.rpc("issue_business_receipt", rpcParams);

  let usedEmailPlaceholder = false;
  if (rpcError && !resolvedEmail && resolvedPhone) {
    usedEmailPlaceholder = true;
    const retry = await serviceClient.rpc("issue_business_receipt", {
      ...rpcParams,
      p_customer_email: PENDING_PHONE_EMAIL_PLACEHOLDER,
    });
    result = retry.data;
    rpcError = retry.error;
  }

  if (rpcError || !result?.id) {
    console.error("[issue-receipt] db write failed:", rpcError);
    return json({ error: "db_error" }, 500, corsHeaders);
  }

  if (resolvedPhone || customerUserId || usedEmailPlaceholder) {
    const updateFields: Record<string, string | null> = {
      customer_phone: resolvedPhone,
      customer_user_id: customerUserId,
    };
    if (usedEmailPlaceholder) {
      updateFields.customer_email = resolvedEmail;
    }

    const { error: contactUpdateError } = await serviceClient
      .from("business_receipts")
      .update(updateFields)
      .eq("id", result.id);

    if (contactUpdateError) {
      console.error("[issue-receipt] contact update failed:", contactUpdateError);
      if (usedEmailPlaceholder) {
        await serviceClient.from("business_receipts").delete().eq("id", result.id);
        return json({ error: "db_migration_required" }, 500, corsHeaders);
      }
    }
  }

  return json({
    id: result.id,
    receipt_number: result.receipt_number,
    status,
    customer_email: resolvedEmail,
    customer_phone: resolvedPhone,
    customer_user_id: customerUserId,
    fiscal_hash: fiscalSignature,
    net_total: netTotal,
    vat_amount: vatAmount,
    gross_total: grossTotal,
    pos_serial: posSerial,
  }, 200, corsHeaders);
});