// supabase/functions/create-shop/index.ts
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.49.1";
import { buildCorsHeaders } from "../_shared/cors.ts";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const ANON_KEY = Deno.env.get("SUPABASE_ANON_KEY")!;
const SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;

const CURRENT_DPA_VERSION = "2026-12";

function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let binary = "";
  for (let i = 0; i < bytes.byteLength; i++) binary += String.fromCharCode(bytes[i]);
  return btoa(binary);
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

Deno.serve(async (req: Request) => {
  const corsHeaders = buildCorsHeaders(req);
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });
  if (req.method !== "POST") return json({ error: "method_not_allowed" }, 405, corsHeaders);

  const authHeader = req.headers.get("Authorization") || "";
  if (!authHeader.startsWith("Bearer ")) return json({ error: "unauthorized" }, 401, corsHeaders);

  const userClient = createClient(SUPABASE_URL, ANON_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { headers: { Authorization: authHeader } },
  });

  const { data: userData, error: userError } = await userClient.auth.getUser();
  if (userError || !userData?.user) return json({ error: "unauthorized" }, 401, corsHeaders);

  let body: Record<string, unknown>;
  try {
    const parsed = await req.json();
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return json({ error: "bad_request" }, 400, corsHeaders);
    }
    body = parsed as Record<string, unknown>;
  } catch {
    return json({ error: "bad_request" }, 400, corsHeaders);
  }

  const shopName = typeof body.shop_name === "string" ? body.shop_name.trim() : "";
  const taxId = typeof body.tax_id === "string" ? body.tax_id.trim() : "";
  const address = typeof body.address === "string" ? body.address.trim() : "";
  const country = typeof body.country === "string" && body.country.trim()
    ? body.country.trim()
    : null;
  const rawCurrency = typeof body.currency === "string" && body.currency.trim()
    ? body.currency.trim().toUpperCase()
    : "EUR";
  const rawDefaultVat = body.default_vat_rate !== undefined && body.default_vat_rate !== null && body.default_vat_rate !== ""
    ? Number(body.default_vat_rate)
    : 0;
  const defaultVatRate = Number.isFinite(rawDefaultVat)
    ? Math.round(rawDefaultVat * 100) / 100
    : NaN;
  const dpaAccepted = body.dpa_accepted === true;
  const rawDpaVersion = typeof body.dpa_version === "string" ? body.dpa_version.trim() : "";
  const dpaVersion = /^[0-9]{4}-[0-9]{2}(?:\.[0-9]+)?$/.test(rawDpaVersion)
    ? rawDpaVersion
    : CURRENT_DPA_VERSION;

  if (
    !shopName || shopName.length > 200 ||
    !taxId || taxId.length > 64 ||
    !address || address.length > 300 ||
    (country !== null && country.length > 100) ||
    !/^[A-Z]{3}$/.test(rawCurrency) ||
    !Number.isFinite(defaultVatRate) || defaultVatRate < 0 || defaultVatRate > 100
  ) {
    return json({ error: "validation_failed" }, 400, corsHeaders);
  }

  if (!dpaAccepted) {
    return json({ error: "dpa_not_accepted" }, 400, corsHeaders);
  }

  const serviceClient = createClient(SUPABASE_URL, SERVICE_ROLE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  // Prevent spam shop creation / unbounded Ed25519 keygen
  const MAX_SHOPS_PER_USER = 10;
  const { count: existingShopCount, error: countErr } = await serviceClient
    .from("shops")
    .select("id", { count: "exact", head: true })
    .eq("owner_id", userData.user.id);

  if (countErr) {
    console.error("[create-shop] count check failed:", countErr);
    return json({ error: "db_error" }, 500, corsHeaders);
  }
  if ((existingShopCount ?? 0) >= MAX_SHOPS_PER_USER) {
    return json({ error: "shop_limit_reached", max_shops: MAX_SHOPS_PER_USER }, 429, corsHeaders);
  }

  let publicKeyBase64: string;
  let privateKeyBase64: string;
  try {
    const keyPair = await crypto.subtle.generateKey(
      { name: "Ed25519", namedCurve: "Ed25519" },
      true,
      ["sign", "verify"],
    );
    const [spki, pkcs8] = await Promise.all([
      crypto.subtle.exportKey("spki", keyPair.publicKey),
      crypto.subtle.exportKey("pkcs8", keyPair.privateKey),
    ]);
    publicKeyBase64 = arrayBufferToBase64(spki);
    privateKeyBase64 = arrayBufferToBase64(pkcs8);
  } catch (err) {
    console.error("[create-shop] keygen failed:", err);
    return json({ error: "keygen_failed" }, 500, corsHeaders);
  }

  const dpaAcceptedAt = new Date().toISOString();

  // Single atomic insert including Ed25519 keypair so a keyless shop can never be created
  const { data: shop, error: insertError } = await serviceClient
    .from("shops")
    .insert([{
      owner_id: userData.user.id,
      shop_name: shopName,
      tax_id: taxId,
      address,
      country,
      currency: rawCurrency,
      default_vat_rate: defaultVatRate,
      dpa_accepted_at: dpaAcceptedAt,
      dpa_version: dpaVersion,
      public_key: publicKeyBase64,
      private_key: privateKeyBase64,
    }])
    .select("id, owner_id, shop_name, tax_id, address, country, currency, default_vat_rate, logo_path, dpa_accepted_at, dpa_version, public_key, created_at")
    .single();

  if (insertError || !shop) {
    if (String(insertError?.message || "").includes("SHOP_LIMIT_REACHED")) {
      return json({ error: "shop_limit_reached", max_shops: MAX_SHOPS_PER_USER }, 429, corsHeaders);
    }
    console.error("[create-shop] insert failed:", insertError);
    return json({ error: "insert_failed", code: insertError?.code || null }, 500, corsHeaders);
  }

  // Provision default location and owner membership automatically so multi-location & RBAC work from day 1
  const { data: profileRow } = await serviceClient
    .from("profiles")
    .select("first_name, last_name, email")
    .eq("id", userData.user.id)
    .maybeSingle();

  const ownerDisplayName = (
    [profileRow?.first_name, profileRow?.last_name].filter(Boolean).join(" ").trim() ||
    String(profileRow?.email || userData.user.email || "").split("@")[0].trim() ||
    "Owner"
  ).slice(0, 120);

  const [{ data: defaultLocation, error: locErr }, { error: memErr }] = await Promise.all([
    serviceClient
      .from("shop_locations")
      .insert([{
        shop_id: shop.id,
        name: shopName.slice(0, 120),
        address,
        is_default: true,
      }])
      .select("id, name, address, contact_phone, contact_email, receipt_prefix, is_default")
      .single(),
    serviceClient
      .from("shop_members")
      .upsert([{
        shop_id: shop.id,
        user_id: userData.user.id,
        role: "owner",
        display_name: ownerDisplayName,
        all_locations: true,
        status: "active",
      }], { onConflict: "shop_id,user_id" }),
  ]);

  if (locErr) console.error("[create-shop] default location insert failed:", locErr);
  if (memErr) console.error("[create-shop] owner membership insert failed:", memErr);

  return json({ shop, default_location: defaultLocation ?? null }, 200, corsHeaders);
});
