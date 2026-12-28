// supabase/functions/create-shop/index.ts
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.49.1";
import { buildCorsHeaders } from "../_shared/cors.ts";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const ANON_KEY = Deno.env.get("SUPABASE_ANON_KEY")!;
const SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;

const CURRENT_DPA_VERSION = "2026-12";
const ALLOWED_BUSINESS_TYPES = new Set([
  "sole_trader",
  "limited_company",
  "partnership",
  "llp",
  "corporation",
  "other",
]);

function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let binary = "";
  for (let i = 0; i < bytes.byteLength; i++) binary += String.fromCharCode(bytes[i]);
  return btoa(binary);
}

function cleanStr(val: unknown, maxLen: number): string | null {
  if (typeof val !== "string") return null;
  const trimmed = val.trim();
  if (!trimmed) return null;
  return trimmed.length <= maxLen ? trimmed : null;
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
  // Legacy tax_id is now optional (NULL for new shops unless explicitly supplied)
  const rawTaxId = typeof body.tax_id === "string" ? body.tax_id.trim() : "";
  const taxId = rawTaxId ? rawTaxId : null;
  const address = typeof body.address === "string" ? body.address.trim() : "";
  const country = typeof body.country === "string" && body.country.trim()
    ? body.country.trim().toUpperCase()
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

  const contactPhone = cleanStr(body.contact_phone, 60);
  const rawContactEmail = cleanStr(body.contact_email, 255);
  const contactEmail = rawContactEmail ? rawContactEmail.toLowerCase() : null;
  const website = cleanStr(body.website, 255);
  const timezone = cleanStr(body.timezone, 80);

  if (
    !shopName || shopName.length > 120 ||
    (taxId !== null && taxId.length > 64) ||
    !address || address.length > 300 ||
    !country || !/^[A-Z]{2}$/.test(country) ||
    !/^[A-Z]{3}$/.test(rawCurrency) ||
    !Number.isFinite(defaultVatRate) || defaultVatRate < 0 || defaultVatRate > 100 ||
    (contactEmail !== null && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(contactEmail)) ||
    (website !== null && !/^https?:\/\/[^\s/$.?#][^\s]*$/i.test(website))
  ) {
    return json({ error: "validation_failed" }, 400, corsHeaders);
  }

  if (!dpaAccepted) {
    return json({ error: "dpa_not_accepted" }, 400, corsHeaders);
  }

  // Optional legal profile fields (never auto-mixed into shops.tax_id)
  const legalObj = (body.legal && typeof body.legal === "object" && !Array.isArray(body.legal))
    ? (body.legal as Record<string, unknown>)
    : {};
  const rawBusinessType = cleanStr(legalObj.business_type ?? body.business_type, 40)?.toLowerCase() ?? null;
  if (rawBusinessType !== null && !ALLOWED_BUSINESS_TYPES.has(rawBusinessType)) {
    return json({ error: "validation_failed" }, 400, corsHeaders);
  }
  const legalName = cleanStr(legalObj.legal_name, 200);
  const registrationNumber = cleanStr(legalObj.registration_number, 80);
  const vatNumber = cleanStr(legalObj.vat_number, 80);
  const legalTaxId = cleanStr(legalObj.tax_id, 80);
  const registeredAddress = cleanStr(legalObj.registered_address, 400);
  const hasLegalUpdates = Boolean(
    rawBusinessType || legalName || registrationNumber || vatNumber || legalTaxId || registeredAddress,
  );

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

  // Single atomic insert including Ed25519 keypair; DB trigger trg_shops_provision_defaults
  // atomically provisions shop_legal_profiles, default shop_locations (inheriting contacts/tz), and owner shop_members.
  const { data: shop, error: insertError } = await serviceClient
    .from("shops")
    .insert([{
      owner_id: userData.user.id,
      shop_name: shopName,
      tax_id: taxId,
      address,
      country,
      currency: rawCurrency,
      contact_phone: contactPhone,
      contact_email: contactEmail,
      website,
      timezone,
      default_vat_rate: defaultVatRate,
      dpa_accepted_at: dpaAcceptedAt,
      dpa_version: dpaVersion,
      public_key: publicKeyBase64,
      private_key: privateKeyBase64,
    }])
    .select("id, owner_id, shop_name, tax_id, address, country, currency, contact_phone, contact_email, website, timezone, default_vat_rate, logo_path, dpa_accepted_at, dpa_version, public_key, created_at")
    .single();

  if (insertError || !shop) {
    if (String(insertError?.message || "").includes("SHOP_LIMIT_REACHED")) {
      return json({ error: "shop_limit_reached", max_shops: MAX_SHOPS_PER_USER }, 429, corsHeaders);
    }
    console.error("[create-shop] insert failed:", insertError);
    return json({ error: "insert_failed", code: insertError?.code || null }, 500, corsHeaders);
  }

  if (hasLegalUpdates) {
    const { error: legalErr } = await serviceClient
      .from("shop_legal_profiles")
      .update({
        business_type: rawBusinessType,
        legal_name: legalName,
        registration_number: registrationNumber,
        vat_number: vatNumber,
        tax_id: legalTaxId,
        registration_country: country,
        registered_address: registeredAddress,
      })
      .eq("shop_id", shop.id);
    if (legalErr) {
      console.error("[create-shop] legal profile update failed:", legalErr);
    }
  }

  const { data: defaultLocation, error: locErr } = await serviceClient
    .from("shop_locations")
    .select("id, name, address, country, timezone, contact_phone, contact_email, phone_mode, email_mode, receipt_prefix, is_default")
    .eq("shop_id", shop.id)
    .eq("is_default", true)
    .maybeSingle();

  if (locErr || !defaultLocation) {
    console.error("[create-shop] default location lookup failed after atomic insert:", locErr);
    return json({ error: "default_location_missing" }, 500, corsHeaders);
  }

  await serviceClient.from("shop_audit_log").insert([{
    shop_id: shop.id,
    actor_id: userData.user.id,
    actor_name: "Owner",
    actor_role: "owner",
    action: "shop_created",
    target_type: "shop",
    target_id: shop.id,
    details: { shop_name: shop.shop_name, country: shop.country, currency: shop.currency },
  }]).then(({ error: auditErr }) => {
    if (auditErr) console.error("[create-shop] audit log failed:", auditErr);
  });

  return json({ shop, default_location: defaultLocation }, 200, corsHeaders);
});
