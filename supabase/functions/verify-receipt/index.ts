// supabase/functions/verify-receipt/index.ts
//
// Серверная верификация чека Valuon по криптографической подписи Ed25519.
//
// Деплой: supabase functions deploy verify-receipt --no-verify-jwt

import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;

const DEFAULT_ALLOWED_ORIGINS = [
  "https://valuon.online",
  "https://www.valuon.online",
  "https://valuon.vercel.app",
  "https://valuon.app",
  "https://www.valuon.app",
  "http://localhost:3000",
  "http://127.0.0.1:3000",
];

function buildCorsHeaders(req: Request): Record<string, string> {
  const origin = req.headers.get("origin") || "";
  const allowEnv = Deno.env.get("ALLOWED_ORIGINS") || "";
  const allowedList = allowEnv
    ? allowEnv.split(",").map((s) => s.trim()).filter(Boolean)
    : DEFAULT_ALLOWED_ORIGINS;

  const isVercelPreview = !allowEnv && /^https:\/\/[a-z0-9-]+\.vercel\.app$/i.test(origin);
  const allowOrigin = (origin && (allowedList.includes(origin) || isVercelPreview))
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

function json(body: unknown, status: number, corsHeaders: Record<string, string>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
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

  let body: { fiscal_hash?: string };
  try {
    body = await req.json();
  } catch {
    return json({ valid: false, error: "bad_request" }, 200, corsHeaders);
  }

  let fiscalHash = (body.fiscal_hash || "").trim();

  // Защита: если клиент случайно передал URL целиком (?sig=... или #sig=...)
  if (fiscalHash.includes("sig=") || fiscalHash.includes("seg=")) {
    const match = fiscalHash.match(/[?&#](?:sig|seg)=([^&#]+)/i);
    if (match && match[1]) {
      fiscalHash = decodeURIComponent(match[1]).trim();
    }
  }

  if (!fiscalHash) {
    return json({ valid: false, error: "missing_fiscal_hash" }, 200, corsHeaders);
  }

  const supabase = createClient(SUPABASE_URL, SERVICE_ROLE_KEY);

  // --- Rate limit по IP ------------------------------------------------
  const xff = req.headers.get("x-forwarded-for");
  const xffParts = xff ? xff.split(",").map((p) => p.trim()).filter(Boolean) : [];
  const ip = xffParts.length > 0
    ? xffParts[xffParts.length - 1]
    : req.headers.get("cf-connecting-ip") || "unknown";
  const ipHash = await sha256Hex(ip);

  const { data: allowed, error: rlError } = await supabase.rpc(
    "check_and_log_verify_attempt",
    { p_ip_hash: ipHash, p_fiscal_hash: fiscalHash, p_limit: 20, p_window: "1 minute" },
  );

  if (rlError) {
    console.error("[verify-receipt] rate limit rpc error:", rlError);
  } else if (allowed === false) {
    return json({ valid: false, error: "rate_limited" }, 200, corsHeaders);
  }

  // --- Получаем чек + открытый ключ магазина через безопасную RPC -------
  const { data, error } = await supabase
    .rpc("verify_get_receipt", { p_fiscal_hash: fiscalHash })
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

    const items: CanonicalItem[] = receipt.items.map((it: Record<string, unknown>) => ({
      itemName: it.item_name,
      qty: it.qty,
      unitPrice: it.unit_price,
      vatRate: it.vat_rate,
      warrantyMonths: it.warranty_months,
      netTotal: it.net_total,
      vatAmount: it.vat_amount,
    }));

    const signData = buildSignaturePayload({
      taxId: shop.tax_id,
      purchaseDate: receipt.purchase_date,
      items,
      netTotal: receipt.net_total,
      vatAmount: receipt.vat_amount,
      grossTotal: receipt.gross_total,
    });

    const isValid = await verifySignature(signData, receipt.fiscal_hash, publicKey);
    await safeMark(supabase, ipHash, isValid);

    if (!isValid) {
      return json({ valid: false, error: "signature_invalid" }, 200, corsHeaders);
    }

    // Добираем актуальный lifecycle_status, причину, сумму возврата, pos_serial
    // и refunded_qty по позициям напрямую через service_role.
    let posSerial: string | null = receipt.pos_serial ?? null;
    let lifecycleStatus: string = receipt.lifecycle_status ?? "active";
    let statusChangedAt: string | null = receipt.status_changed_at ?? null;
    let statusReason: string | null = receipt.status_reason ?? null;
    let refundedAmount = Number(receipt.refunded_amount ?? 0) || 0;
    let responseItems: Array<Record<string, unknown>> = receipt.items.map((it: Record<string, unknown>) => ({
      item_name: it.item_name,
      item_kind: it.item_kind === 'service' ? 'service' : 'product',
      qty: it.qty,
      unit_price: it.unit_price,
      warranty_months: it.warranty_months,
      gross_total: it.gross_total,
      refunded_qty: Number(it.refunded_qty ?? 0) || 0,
    }));

    try {
      const { data: liveMeta } = await supabase
        .from("business_receipts")
        .select(
          "pos_serial, lifecycle_status, status_changed_at, status_reason, refunded_amount, receipt_items(item_name, item_kind, qty, unit_price, warranty_months, gross_total, sort_order, refunded_qty)",
        )
        .eq("fiscal_hash", fiscalHash)
        .maybeSingle();

      if (liveMeta) {
        if (posSerial === null && liveMeta.pos_serial) {
          posSerial = liveMeta.pos_serial;
        }
        lifecycleStatus = liveMeta.lifecycle_status ?? lifecycleStatus;
        statusChangedAt = liveMeta.status_changed_at ?? statusChangedAt;
        statusReason = liveMeta.status_reason ?? statusReason;
        refundedAmount = Number(liveMeta.refunded_amount ?? 0) || 0;

        if (Array.isArray(liveMeta.receipt_items) && liveMeta.receipt_items.length > 0) {
          const sorted = [...liveMeta.receipt_items].sort(
            (a: Record<string, unknown>, b: Record<string, unknown>) =>
              (Number(a.sort_order) || 0) - (Number(b.sort_order) || 0),
          );
          responseItems = sorted.map((it: Record<string, unknown>) => ({
            item_name: it.item_name,
            item_kind: it.item_kind === 'service' ? 'service' : 'product',
            qty: it.qty,
            unit_price: it.unit_price,
            warranty_months: it.warranty_months,
            gross_total: it.gross_total,
            refunded_qty: Number(it.refunded_qty ?? 0) || 0,
          }));
        }
      }
    } catch (e) {
      console.error("[verify-receipt] live metadata fetch failed:", e);
    }

    // Клиенту отдаём только то, что нужно для отображения результата —
    // без public_key, без сырой подписи, без внутренних id и контактов покупателя.
    return json({
      valid: true,
      receipt: {
        receiptNumber: receipt.receipt_number,
        purchaseDate: receipt.purchase_date,
        paymentMethod: receipt.payment_method,
        status: receipt.status,
        lifecycleStatus,
        statusChangedAt,
        statusReason,
        refundedAmount,
        posSerial,
        netTotal: receipt.net_total,
        vatAmount: receipt.vat_amount,
        grossTotal: receipt.gross_total,
        currency: receipt.currency,
        items: responseItems,
      },
      shop: {
        shopName: shop.shop_name,
        logoPath: shop.logo_path ?? null,
      },
    }, 200, corsHeaders);
  } catch (err) {
    console.error("[verify-receipt] verification error:", err);
    await safeMark(supabase, ipHash, false);
    return json({ valid: false, error: "verification_failed" }, 200, corsHeaders);
  }
});